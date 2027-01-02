"""The search over an assistant's knowledge base: by words (BM25) and by meaning together."""

import asyncio
import hashlib
import logging
import math
import re
from collections import Counter
from dataclasses import dataclass, field
from typing import Protocol

import numpy as np

from .auth import encode
from .db import Db, Row

log = logging.getLogger(__name__)

CHUNK_SIZE = 1200
SHORT = 150
RETRY_SECONDS = 5 * 60


@dataclass
class Passage:
    knowledge_id: str
    title: str
    text: str
    score: float
    coverage: float
    """Share (0-1) of the question's informative words found in the passage."""
    similarity: float | None
    """How close the meaning is, if the passage has a vector."""


class Embedder(Protocol):
    """Turns a text into a vector. Texts that mean the same have vectors that are close, in any language."""

    model: str
    """Names the model and its settings. Vectors from different models can't be compared."""

    async def embed(self, text: str) -> np.ndarray: ...


@dataclass
class Chunk:
    knowledge_id: str
    title: str
    text: str
    priority: int
    counts: Counter[str]
    length: int
    hash: str
    """Identifies the text in the table of vectors."""
    vector: np.ndarray | None = None


# ------------------------------------------------------------------ Words

# Uzbek is written in Latin and in Cyrillic, and shares many words with Russian (бюджет, budjet).
# Writing everything in one alphabet lets them match.
_LATIN = str.maketrans(
    {
        "а": "a", "б": "b", "в": "v", "г": "g", "ғ": "g", "д": "d", "е": "e", "ё": "yo", "ж": "j", "з": "z",
        "и": "i", "й": "y", "к": "k", "қ": "q", "л": "l", "м": "m", "н": "n", "о": "o", "ў": "o", "п": "p",
        "р": "r", "с": "s", "т": "t", "у": "u", "ф": "f", "х": "x", "ҳ": "h", "ц": "s", "ч": "ç", "ш": "ş",
        "щ": "ş", "ъ": "", "ы": "i", "ь": "", "э": "e", "ю": "yu", "я": "ya", "ö": "o", "ğ": "g",
    }
)  # fmt: skip
_APOSTROPHES = str.maketrans("", "", "'’‘ʻʼ`")
_YE = re.compile(r"(?<![^\W\d_])е|(?<=[аеёиоуўэюяъь])е")
_SOFT_Y = re.compile(r"(?<=[bcdfghjklmnpqrstvxzçş])y(?=[aou])")
_THOUSANDS = re.compile(r"(?<=[0-9])[ \u00a0,](?=[0-9]{3}(?![0-9]))")
_WORD = re.compile(r"[^\W_]+")
_DIGIT = re.compile(r"[0-9]")


def simplify(text: str) -> str:
    """Lower case, one alphabet, and one spelling for the variants of Uzbek Latin (oʻ/o'/ö, sh/ş, ch/ç)."""
    text = _YE.sub("ye", text.lower().translate(_APOSTROPHES)).translate(_LATIN)
    text = text.replace("sh", "ş").replace("ch", "ç").replace("ts", "s")
    # byudjet and budjet, oktyabr and oktabr.
    text = _SOFT_Y.sub("", text)
    # 1 250 000 and 1,250,000 are the same number.
    return _THOUSANDS.sub("", text)


def _words(text: str) -> list[str]:
    return _WORD.findall(simplify(text))


_STOPWORDS = frozenset(
    _words(
        """the an is are was were be to of in on for and or it this that what which who how do does did can i you we
        my our your me with at by from as if about there
        и в во на не что как это по с со к у за из от до для или а но мы вы я он она они наш ваш мой какой какая какие
        каков сколько когда где есть ли был была было были
        va bu shu bilan uchun qanday qancha qaysi nima men siz biz ham yoki esa edi bor necha qachon qayerda haqida
        mening bizning"""
    )
)


def tokenize(text: str) -> list[str]:
    """
    Shortens each word to a stem. Russian and Uzbek put their endings at the end of the word, so a fixed
    prefix is a workable stemmer for all three languages.
    """
    tokens = []
    for word in _words(text):
        number = _DIGIT.search(word)
        if (len(word) > 1 or number) and word not in _STOPWORDS:
            tokens.append(word if number else word[:5])
    return tokens


# ----------------------------------------------------------------- Pieces


@dataclass
class Piece:
    context: str
    """The headings the text stands under, for example "Report for September > Costs"."""
    text: str


_MARKED = re.compile(r"^#{1,6}\s", re.M)
_MARK = re.compile(r"(#{1,6})\s+(.+)")
_LETTER = re.compile(r"[^\W\d_]")
_NOT_A_HEADING = re.compile(r"[.!?;,]$|:\s*\S| \| |^[-–•*]\s")

_Heading = tuple[int, str]


def _looks_like_heading(line: str) -> bool:
    """Without markup, a heading is a short line that is neither a sentence, a list item nor a value."""
    return len(line) <= 100 and bool(_LETTER.search(line)) and not _NOT_A_HEADING.search(line)


def _heading_of(lines: list[str], marked: bool, is_title: bool) -> _Heading | None:
    """The heading a paragraph starts with, and its level. Level 1 is the title of the document."""
    if marked:
        mark = _MARK.fullmatch(lines[0]) if lines else None
        return (len(mark[1]), mark[2]) if mark else None
    count = next((i for i, line in enumerate(lines) if not _looks_like_heading(line)), None)
    if count is None:
        # Nothing but short lines is a list, unless there is only one.
        count = int(len(lines) == 1)
    return (1 if is_title else 2, " > ".join(lines[:count])) if 0 < count <= 3 else None


def chunk_text(document: str, size: int = CHUNK_SIZE) -> list[Piece]:
    """
    Splits on paragraphs, then lines, then length, so table rows stay whole. Each piece keeps its
    headings, because a figure means little without its period.
    """
    marked = bool(_MARKED.search(document))
    document = re.sub(r"\n(?=#{1,6}\s)", "\n\n", document.replace("\r\n", "\n"))
    paragraphs = []
    for paragraph in re.split(r"\n\s*\n", document):
        lines = [line.strip() for line in paragraph.split("\n")]
        if lines := [line for line in lines if line]:
            paragraphs.append(lines)

    pieces: list[Piece] = []
    headings: list[_Heading] = []
    current = Piece("", "")

    for i, lines in enumerate(paragraphs):
        # The first line is the title if another heading follows it directly.
        following = paragraphs[i + 1] if i + 1 < len(paragraphs) else []
        is_title = i == 0 and len(lines) == 1 and _heading_of(following, marked, False) is not None
        found = _heading_of(lines, marked, is_title)
        if found:
            headings = [h for h in headings if h[0] < found[0]]
            # A new section starts a new piece: the meaning of a mixed one is blurred. Very short ones stay together.
            if len(current.text) > SHORT:
                pieces.append(current)
                current = Piece("", "")
            if marked:
                lines = [found[1], *lines[1:]]
        paragraph = "\n".join(lines)
        for part in lines if len(paragraph) > size else [paragraph]:
            for at in range(0, len(part), size):
                text = part[at : at + size]
                if current.text and len(current.text) + len(text) + 1 > size:
                    pieces.append(current)
                    current = Piece("", "")
                if current.text:
                    current.text += f"\n{text}"
                else:
                    current = Piece(" > ".join(h[1] for h in headings), text)
                if found and found not in headings:
                    headings.append(found)
    if current.text:
        pieces.append(current)
    return pieces


def _read(entry: Row) -> list[Chunk]:
    chunks = []
    for piece in chunk_text(entry["content"]):
        text = f"{piece.context}\n{piece.text}" if piece.context else piece.text
        tokens = tokenize(f"{entry['title']} {text}")
        digest = hashlib.sha256(f"{entry['title']}\n{text}".encode()).digest()
        chunks.append(
            Chunk(entry["id"], entry["title"], text, entry["priority"], Counter(tokens), len(tokens), encode(digest))
        )
    return chunks


# ------------------------------------------------------------------ Index


@dataclass
class _Library:
    """What is known about one assistant's published texts."""

    entries: dict[str, tuple[tuple[str, str, int], list[Chunk]]] = field(default_factory=dict)
    """By id: what the entry said when it was read, and its chunks. Only what changed is read again."""
    chunks: list[Chunk] = field(default_factory=list)


class KnowledgeIndex:
    def __init__(self, db: Db, embedder: Embedder | None = None):
        """Without an embedder the search goes by words only."""
        self._db = db
        self._embedder = embedder
        self._libraries: dict[str, _Library] = {}
        self._outdated: set[str] = set()
        self._queue: dict[str, None] = {}
        self._work_task: asyncio.Task[None] | None = None
        self._working = False
        self._model_ready = False
        self._failed = False

    def start(self) -> None:
        """Loads the model and prepares everything that has no vectors yet, in the background."""
        if not self._embedder:
            return
        self._db.run("DELETE FROM vectors WHERE model != ?", self._embedder.model)
        for row in self._db.all("SELECT id FROM assistants"):
            self._queue[row["id"]] = None
        self._wake()

    def invalidate(self, assistant_id: str) -> None:
        """Call after any change to an assistant's knowledge."""
        self._outdated.add(assistant_id)
        if self._embedder:
            self._queue[assistant_id] = None
            self._wake()

    def status(self, assistant_id: str) -> Row:
        """
        off: no model, so the search goes by words only. preparing: the model or some vectors aren't
        there yet, and those texts are found by words until they are.
        """
        if not self._embedder:
            return {"state": "off", "done": 0, "total": 0}
        chunks = self._chunks(assistant_id)
        done = sum(chunk.vector is not None for chunk in chunks)
        ready = self._model_ready and done == len(chunks)
        state = "ready" if ready else "failed" if self._failed else "preparing"
        return {"state": state, "done": done, "total": len(chunks)}

    def by_meaning(self, assistant_id: str) -> bool:
        """True when a question finds texts in other languages and other words."""
        return self.status(assistant_id)["state"] == "ready"

    def _wake(self) -> None:
        if not self._working and self._embedder:
            self._working = True
            self._work_task = asyncio.create_task(self._work(self._embedder))

    async def _work(self, embedder: Embedder) -> None:
        try:
            if not self._model_ready:
                # Loads the model now, so that the first question doesn't wait for it.
                await embedder.embed(".")
                self._model_ready = True
            while self._queue:
                assistant_id = next(iter(self._queue))
                del self._queue[assistant_id]
                await self._prepare(assistant_id, embedder)
            self._failed = False
        except Exception as error:
            if not self._failed:
                log.error("Search by meaning is not available, so the search goes by words: %s", error)
            self._failed = True
            asyncio.get_running_loop().call_later(RETRY_SECONDS, self.start)
        finally:
            self._working = False

    async def _prepare(self, assistant_id: str, embedder: Embedder) -> None:
        chunks = self._chunks(assistant_id)
        for chunk in chunks:
            if chunk.vector is not None:
                continue
            # One at a time: more are no faster, and a visitor's question would wait for all of them.
            chunk.vector = await embedder.embed(f"{chunk.title}\n{chunk.text}")
            # The entry may have been deleted in the meantime.
            self._db.run(
                """INSERT OR REPLACE INTO vectors (knowledge_id, hash, model, vector)
                   SELECT id, ?, ?, ? FROM knowledge WHERE id = ?""",
                chunk.hash, embedder.model, chunk.vector.astype("<f4").tobytes(), chunk.knowledge_id,
            )  # fmt: skip
            # The knowledge has changed, and that change is next in the queue.
            if self._chunks(assistant_id) is not chunks:
                return
        current = {(chunk.knowledge_id, chunk.hash) for chunk in chunks}
        for row in self._vectors(assistant_id, "v.knowledge_id, v.hash"):
            if (row["knowledge_id"], row["hash"]) not in current:
                self._db.run(
                    "DELETE FROM vectors WHERE knowledge_id = ? AND hash = ?", row["knowledge_id"], row["hash"]
                )

    def _published(self, assistant_id: str) -> list[Row]:
        return self._db.all("SELECT * FROM knowledge WHERE assistant_id = ? AND status = 'published'", assistant_id)

    def _vectors(self, assistant_id: str, columns: str) -> list[Row]:
        return self._db.all(
            f"""SELECT {columns} FROM vectors v JOIN knowledge k ON k.id = v.knowledge_id
                WHERE k.assistant_id = ? AND k.status = 'published'""",
            assistant_id,
        )

    def _chunks(self, assistant_id: str) -> list[Chunk]:
        """A new list whenever the knowledge has changed."""
        known = self._libraries.get(assistant_id)
        if known and assistant_id not in self._outdated:
            return known.chunks
        self._outdated.discard(assistant_id)

        library = _Library()
        fresh: list[Chunk] = []
        for entry in self._published(assistant_id):
            content = (entry["title"], entry["content"], entry["priority"])
            before = known.entries.get(entry["id"]) if known else None
            if before and before[0] == content:
                chunks = before[1]
            else:
                chunks = _read(entry)
                fresh += chunks
            library.entries[entry["id"]] = (content, chunks)
            library.chunks += chunks
        if fresh and self._embedder:
            vectors = {
                (row["knowledge_id"], row["hash"]): row["vector"]
                for row in self._vectors(assistant_id, "v.knowledge_id, v.hash, v.vector")
            }
            for chunk in fresh:
                if vector := vectors.get((chunk.knowledge_id, chunk.hash)):
                    chunk.vector = np.frombuffer(vector, "<f4")
        self._libraries[assistant_id] = library
        return library.chunks

    def exact_answer(self, assistant_id: str, question: str) -> Row | None:
        """An "exact answer" entry whose question is the same as the visitor's."""
        wanted = _words(question)
        if not wanted:
            return None
        same = [e for e in self._published(assistant_id) if e["kind"] == "qa" and _words(e["title"]) == wanted]
        return max(same, key=lambda entry: entry["priority"], default=None)

    async def _embed_query(self, query: str) -> np.ndarray | None:
        if not self._embedder or not self._model_ready:
            return None
        try:
            return await self._embedder.embed(query)
        except Exception as error:
            log.error("This question was searched by words only: %s", error)
            return None

    async def search(self, assistant_id: str, query: str, limit: int = 6) -> list[Passage]:
        """Ranks by words (BM25) and by meaning together, with a small boost for priority."""
        meaning = await self._embed_query(query)
        chunks = self._chunks(assistant_id)
        terms = list(dict.fromkeys(tokenize(query)))
        if not chunks or (not terms and meaning is None):
            return []

        average_length = sum(chunk.length for chunk in chunks) / len(chunks) or 1
        weights = {}
        for term in terms:
            containing = sum(term in chunk.counts for chunk in chunks)
            weights[term] = math.log(1 + (len(chunks) - containing + 0.5) / (containing + 0.5))
        total_weight = sum(weights.values()) or 1
        similarities = [
            float(meaning @ chunk.vector) if meaning is not None and chunk.vector is not None else None
            for chunk in chunks
        ]
        known = [similarity for similarity in similarities if similarity is not None]
        lowest, highest = min(known, default=0), max(known, default=0)

        passages = []
        for chunk, similarity in zip(chunks, similarities, strict=True):
            words = found = 0.0
            for term, weight in weights.items():
                if count := chunk.counts.get(term):
                    found += weight
                    words += weight * count / (count + 1.2 * (0.25 + 0.75 * chunk.length / average_length))
            # Both parts run from 0 to 1 and count the same. tests/search shows that other weights do no better.
            close = 0.0
            if similarity is not None:
                close = (similarity - lowest) / (highest - lowest) if highest > lowest else 1.0
            score = (words / total_weight + close) * (1 + 0.1 * (chunk.priority - 1))
            if score > 0:
                passages.append(
                    Passage(chunk.knowledge_id, chunk.title, chunk.text, score, found / total_weight, similarity)
                )
        return sorted(passages, key=lambda passage: -passage.score)[:limit]
