import re
from types import SimpleNamespace

import numpy as np
import pytest
from support import until

from cfo_chatbot.db import Db, new_id, now
from cfo_chatbot.sample import add_sample
from cfo_chatbot.search import KnowledgeIndex, chunk_text, tokenize


def sample() -> tuple[str, KnowledgeIndex]:
    db = Db(None)
    add_sample(db)
    return db.all("SELECT id FROM assistants")[0]["id"], KnowledgeIndex(db)


def test_uzbek_spelling_variants_give_the_same_tokens():
    assert tokenize("to‘lov ko'rib chiqish") == tokenize("tölov körib çiqiş")


@pytest.mark.parametrize(
    ("cyrillic", "latin"),
    [
        ("соф фойда", "sof foyda"),
        ("тўловни тасдиқлаш", "to'lovni tasdiqlash"),
        ("бюджет маркетинга", "byudjet marketing"),
        ("сентябрь, октябрь", "sentabr, oktyabr"),
    ],
)
def test_cyrillic_and_latin_give_the_same_tokens(cyrillic, latin):
    assert tokenize(cyrillic) == tokenize(latin)


def test_numbers_match_whichever_way_thousands_are_separated():
    assert tokenize("1 250 000") == tokenize("1,250,000")


@pytest.mark.parametrize(
    ("question", "title"),
    [
        ("To'lovlarni kim tasdiqlaydi?", "To'lovlarni tasdiqlash tartibi"),
        ("остаток на конец месяца", "Движение денежных средств, сентябрь 2026"),
        ("marketing budget", "Budget 2026 by department"),
        ("sof foyda", "Moliyaviy natijalar, 2026-yil III chorak"),
    ],
)
async def test_finds_the_right_document(question, title):
    project, index = sample()
    assert (await index.search(project, question))[0].title == title


def test_exact_answers_ignore_case_and_punctuation():
    project, index = sample()
    found = index.exact_answer(project, "как закрыть месяц")
    assert found and "Закрыть период" in found["content"]
    assert index.exact_answer(project, "как закрыть год") is None


def test_chunks_keep_all_the_text_and_stay_within_the_size():
    text = "\n".join(f"Line {i} {'x' * 40}" for i in range(200))
    chunks = [piece.text for piece in chunk_text(text)]
    assert all(len(chunk) <= 1200 for chunk in chunks)
    assert "\n".join(chunks) == text
    assert len("".join(piece.text for piece in chunk_text("y" * 3000))) == 3000


def test_every_piece_of_a_long_text_says_which_section_it_belongs_to():
    def rows(n: int) -> str:
        return "\n".join(f"Item {n}.{i}: {i * 10} mln" for i in range(100))

    def context(pieces, text: str) -> str:
        return next(piece.context for piece in pieces if text in piece.text)

    plain = chunk_text(f"Report 2026\n\nAugust\n{rows(8)}\n\nSeptember\n{rows(9)}")
    assert context(plain, "Item 8.99:") == "Report 2026 > August"
    assert context(plain, "Item 9.99:") == "Report 2026 > September"
    # Without a title, the first month must not stick to the second one.
    assert context(chunk_text(f"August\n{rows(8)}\n\nSeptember\n{rows(9)}"), "Item 9.99:") == "September"
    marked = chunk_text(f"# Report\n## Costs\n### Rent\n{rows(1)}\n## Income\n{rows(2)}")
    assert context(marked, "Item 1.99:") == "Report > Costs > Rent"
    assert context(marked, "Item 2.99:") == "Report > Income"


class FakeModel:
    """Stands in for the model: one direction per subject, in whatever language."""

    subjects = ("profit|прибыль|foyda", "salar|зарплат|oylik", "rent|аренд|ijara")

    def __init__(self, model: str = "fake"):
        self.model = model
        self.embedded: list[str] = []

    async def embed(self, text: str) -> np.ndarray:
        # "." only loads the model.
        if text != ".":
            self.embedded.append(text)
        found = [float(bool(re.search(subject, text, re.I))) for subject in self.subjects]
        vector = np.array([*found, 0.1], dtype=np.float32)
        return vector / np.linalg.norm(vector)


class BrokenModel(FakeModel):
    async def embed(self, text: str) -> np.ndarray:
        raise RuntimeError("no model")


class Library(SimpleNamespace):
    def add(self, title: str, content: str) -> str:
        entry = {
            "id": new_id(), "assistant_id": self.project, "kind": "text", "title": title, "content": content,
            "status": "published", "updated_at": now(),
        }  # fmt: skip
        self.db.insert("knowledge", entry)
        self.index.invalidate(self.project)
        return entry["id"]

    async def ready(self) -> None:
        await until(lambda: self.index.status(self.project)["state"] == "ready")

    async def first(self, question: str) -> str:
        return (await self.index.search(self.project, question))[0].title

    def vectors(self) -> int:
        return len(self.db.all("SELECT 1 FROM vectors"))


def library(model: FakeModel, db: Db | None = None) -> Library:
    db = db or Db(None)
    project = (db.get("SELECT id FROM assistants") or db.create_assistant(name="Test"))["id"]
    return Library(db=db, project=project, index=KnowledgeIndex(db, model))


async def test_a_question_finds_a_text_in_another_language():
    books = library(FakeModel())
    books.add("Sof foyda", "640 mln so'm")
    books.add("Аренда офиса", "48 млн сум")
    await books.ready()
    assert await books.first("net profit") == "Sof foyda"
    assert await books.first("office rent") == "Аренда офиса"


async def test_vectors_are_kept_renewed_after_a_change_and_deleted_with_the_text():
    model = FakeModel()
    books = library(model)
    entry = books.add("Sof foyda", "640 mln so'm")
    books.add("Аренда офиса", "48 млн сум")
    await books.ready()
    assert len(model.embedded) == 2

    books.db.update("knowledge", entry, {"content": "700 mln so'm"})
    books.index.invalidate(books.project)
    await books.ready()
    assert len(model.embedded) == 3
    await until(lambda: books.vectors() == 2)

    # After a restart nothing has to be computed again, unless the model is another one.
    again = FakeModel()
    restarted = library(again, books.db)
    restarted.index.start()
    await restarted.ready()
    assert again.embedded == []
    other = library(FakeModel("other"), books.db)
    other.index.start()
    await other.ready()
    assert books.db.all("SELECT DISTINCT model FROM vectors") == [{"model": "other"}]

    books.db.run("DELETE FROM knowledge WHERE id = ?", entry)
    assert books.vectors() == 1


async def test_a_text_deleted_while_it_is_being_prepared_leaves_nothing_behind():
    books = library(FakeModel())
    books.add("Аренда офиса", "48 млн сум")
    await books.ready()
    entry = books.add("Sof foyda", "640 mln so'm")
    books.db.run("DELETE FROM knowledge WHERE id = ?", entry)
    books.index.invalidate(books.project)
    await books.ready()
    assert books.vectors() == 1


async def test_without_the_model_the_search_still_goes_by_words(caplog):
    books = library(BrokenModel())
    books.add("Sof foyda", "640 mln so'm")
    await until(lambda: books.index.status(books.project)["state"] == "failed")
    assert await books.first("sof foyda") == "Sof foyda"
    assert await books.index.search(books.project, "net profit") == []
    assert len(caplog.records) == 1


async def test_only_published_texts_of_the_same_project_are_found():
    books = library(FakeModel())
    books.add("Sof foyda", "640 mln so'm")
    other = Library(db=books.db, index=books.index, project=books.db.create_assistant(name="Other")["id"])
    await books.ready()
    assert await other.index.search(other.project, "sof foyda") == []
    books.db.run("UPDATE knowledge SET status = 'draft'")
    books.index.invalidate(books.project)
    assert await books.index.search(books.project, "sof foyda") == []
