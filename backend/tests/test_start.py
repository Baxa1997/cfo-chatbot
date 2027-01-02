"""The server as it is started, with its settings and its files."""

import os

import httpx
import pytest

from cfo_chatbot.config import load_settings
from cfo_chatbot.main import build


@pytest.fixture
def folder(tmp_path, monkeypatch):
    """A folder to start in. It has a key in .env, and a built dashboard."""
    monkeypatch.chdir(tmp_path)
    settings = {
        "ANTHROPIC_API_KEY": "sk-test",
        "ADMIN_PASSWORD": "from the file",
        "SEARCH_BY_MEANING": "0",
        "PORT": "8123",
    }
    (tmp_path / ".env").write_text("".join(f"{name}={value}\n" for name, value in settings.items()))
    (tmp_path / "dist/assets").mkdir(parents=True)
    (tmp_path / "dist/index.html").write_text("<p>dashboard</p>")
    (tmp_path / "dist/widget.js").write_text("chat()")
    (tmp_path / "dist/assets/a-1.js").write_text("a()")
    # So that what is read from the file is forgotten after the test.
    monkeypatch.setattr(os, "environ", os.environ.copy())
    for name in (*settings, "DATA_DIR"):
        os.environ.pop(name, None)
    return tmp_path


async def config(app) -> dict:
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app), base_url="http://test") as client:
        signed_in = await client.post("/api/login", json={"password": "from the file"})
        assert signed_in.status_code == 200
        return (await client.get("/api/admin/assistants")).json()


async def test_settings_come_from_the_file(folder):
    assert load_settings().port == 8123
    found = await config(build())
    assert found["live"] is True
    assert [project["name"] for project in found["assistants"]] == ["CFO Demo"]
    assert (folder / "data/chatbot.db").exists()


async def test_claude_can_be_switched_off_although_the_file_has_a_key(folder):
    os.environ["ANTHROPIC_API_KEY"] = ""
    # The command reads the settings once before the server does.
    load_settings()
    assert (await config(build()))["live"] is False


async def test_the_dashboard_and_the_chat_are_served(folder):
    async with httpx.AsyncClient(transport=httpx.ASGITransport(build()), base_url="http://test") as client:
        for address in ("/", "/settings", "/conversations/1"):
            page = await client.get(address)
            assert (page.status_code, page.text, page.headers["cache-control"]) == (200, "<p>dashboard</p>", "no-cache")
        chat = await client.get("/widget.js")
        assert (chat.text, chat.headers["content-type"]) == ("chat()", "text/javascript; charset=utf-8")
        assert "immutable" in (await client.get("/assets/a-1.js")).headers["cache-control"]
        for address in ("/api", "/api/", "/api/nothing"):
            assert (await client.get(address)).json() == {"error": "not_found"}
        for address in ("/../.env", "/%2e%2e/.env", "/..%2f.env", "/.env"):
            assert "sk-test" not in (await client.get(address)).text
