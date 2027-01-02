"""Runs the language model of the search on this server, so no text leaves it."""

import asyncio
import hashlib
import logging
import os
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from pathlib import Path, PurePosixPath

import httpx
import numpy as np
import onnxruntime
from tokenizers import CompiledTokenizer, Tokenizer, Truncation

log = logging.getLogger(__name__)

MAX_TOKENS = 512


@dataclass(frozen=True)
class ModelFile:
    path: str
    sha256: str


@dataclass(frozen=True)
class ModelInfo:
    repository: str
    """On Hugging Face."""
    revision: str
    weights: ModelFile
    tokenizer: ModelFile


# BGE-M3, MIT licence. The smaller models tried were much worse at Uzbek: see tests/search.
MODEL = ModelInfo(
    repository="Xenova/bge-m3",
    revision="4de13258303883538bd53b696b452bf8099f0858",
    weights=ModelFile("onnx/model_quantized.onnx", "0826f8c1ab9edf1801db86c61919d4d108e8bfc0b809ec823ad366882ff0b77d"),
    tokenizer=ModelFile("tokenizer.json", "6710678b12670bc442b99edc952c4d996ae309a7020c1fa0096dd245c2faf790"),
)


class LocalEmbedder:
    def __init__(self, info: ModelInfo, folder: Path, host: str = "https://huggingface.co"):
        """The model is downloaded into `folder` the first time."""
        self.model = f"{info.repository}@{info.revision[:12]}:{info.weights.path}"
        self._info = info
        self._folder = folder / info.revision
        self._host = host
        # A thread of its own, because the work would otherwise hold up every other request.
        self._thread = ThreadPoolExecutor(1, "model")
        self._loaded: tuple[CompiledTokenizer, onnxruntime.InferenceSession] | None = None
        self._closed = False

    async def embed(self, text: str) -> np.ndarray:
        return await asyncio.get_running_loop().run_in_executor(self._thread, self._embed, text)

    def close(self) -> None:
        self._closed = True
        self._thread.shutdown(wait=False, cancel_futures=True)

    def _embed(self, text: str) -> np.ndarray:
        # If loading fails, the next call tries again.
        tokenizer, session = self._loaded = self._loaded or self._load()
        ids = np.array([tokenizer.encode(text).ids], dtype=np.int64)
        output = np.asarray(session.run(None, {"input_ids": ids, "attention_mask": np.ones_like(ids)})[0])
        # In this model the first token stands for the whole text.
        vector = output[0, 0].astype(np.float32)
        return vector / (float(np.linalg.norm(vector)) or 1.0)

    def _load(self) -> tuple[CompiledTokenizer, onnxruntime.InferenceSession]:
        # The large file last, so that a failure shows early.
        tokenizer = Tokenizer.from_file(str(self._file(self._info.tokenizer)))
        tokenizer.truncation = Truncation(MAX_TOKENS)
        tokenizer.padding = None
        weights = self._file(self._info.weights)
        options = onnxruntime.SessionOptions()
        # One processor stays free for the server itself.
        options.intra_op_num_threads = max(1, (os.cpu_count() or 2) - 1)
        session = onnxruntime.InferenceSession(str(weights), options, providers=["CPUExecutionProvider"])
        return tokenizer.compile(), session

    def _file(self, file: ModelFile) -> Path:
        """Downloads a file once. Only the exact file that was tested is accepted."""
        target = self._folder / PurePosixPath(file.path).name
        if target.exists():
            return target
        self._folder.mkdir(parents=True, exist_ok=True)
        part = target.with_name(f"{target.name}.part")
        digest = hashlib.sha256()
        address = f"{self._host}/{self._info.repository}/resolve/{self._info.revision}/{file.path}"
        log.info("Downloading %s", address)
        try:
            with httpx.stream("GET", address, follow_redirects=True, timeout=60) as response, part.open("wb") as output:
                if response.status_code != 200:
                    raise RuntimeError(f"{file.path}: HTTP {response.status_code} from {self._host}")
                for data in response.iter_bytes(1 << 20):
                    if self._closed:
                        raise RuntimeError("The server is stopping")
                    digest.update(data)
                    output.write(data)
            if digest.hexdigest() != file.sha256:
                raise RuntimeError(f"{file.path} is not the expected file")
            part.rename(target)
        finally:
            part.unlink(missing_ok=True)
        return target
