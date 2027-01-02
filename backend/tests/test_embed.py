import httpx
import pytest

from cfo_chatbot import embed
from cfo_chatbot.embed import MODEL, LocalEmbedder


async def test_a_file_that_isnt_the_tested_model_is_refused_and_the_next_call_tries_again(tmp_path, monkeypatch):
    requests = []

    def answer(request: httpx.Request) -> httpx.Response:
        requests.append(request.url.path)
        return httpx.Response(200, content=b"something else")

    client = httpx.Client(transport=httpx.MockTransport(answer))
    monkeypatch.setattr(embed.httpx, "stream", client.stream)
    embedder = LocalEmbedder(MODEL, tmp_path, "https://models.test")
    try:
        for _ in range(2):
            with pytest.raises(RuntimeError, match="is not the expected file"):
                await embedder.embed("a")
    finally:
        embedder.close()
    assert requests == [f"/{MODEL.repository}/resolve/{MODEL.revision}/{MODEL.tokenizer.path}"] * 2
    assert [path for path in tmp_path.rglob("*") if path.is_file()] == []
