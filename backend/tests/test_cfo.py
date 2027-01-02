import json
import re
from types import SimpleNamespace

import pytest
from support import FakeCfo, FakeClaude, says, serve

from cfo_chatbot.cfo import mask_numbers, read_articles, shorten

TASKS = [
    {"id": "invoice-draft", "title": "Create an invoice draft", "about": "From the first click to Save."},
    {"id": "add-employee", "title": "Add an employee", "about": "Fill in the form."},
]


class World(SimpleNamespace):
    async def connect(self) -> dict:
        return await self.server.admin("POST", f"{self.at}/cfo")

    async def send(self, body: dict | None = None, **headers: str):
        asked = {
            "v": 1, "lang": "en", "api": FakeCfo.url, "page": "/account/edo/drafts", "tasks": TASKS,
            "question": "creating an invoice", **(body or {}),
        }  # fmt: skip
        return await self.server.call(
            "POST", f"/guide/chat?key={self.key}", asked, headers={"authorization": "Bearer good-1", **headers}
        )

    async def ask(self, **body) -> dict:
        return (await self.send(body)).json()

    async def read(self, conversation: str, after: int = 0, key: str = ""):
        address = f"/guide/chat?key={key or self.key}&conversation={conversation}&after={after}"
        return await self.server.call("GET", address)


@pytest.fixture
def claude():
    return None


@pytest.fixture
async def world(claude):
    cfo = FakeCfo()
    async with serve(cfo=cfo, claude=claude) as server:
        project = server.db.create_assistant(name="CFO.uz")
        at = f"/assistants/{project['id']}"
        yield World(server=server, db=server.db, cfo=cfo, at=at, key=project["public_key"])


async def test_connecting_copies_the_published_articles_in_every_language_they_are_written_in(world):
    assert await world.server.admin("GET", f"{world.at}/cfo") == {"connected": False}
    status = await world.connect()
    assert (status["connected"], status["articles"], status["error"], status["apis"]) == (True, 2, "", [FakeCfo.url])
    assert [row["title"] for row in world.db.all("SELECT title FROM knowledge ORDER BY title")] == [
        "Creating an invoice",
        "Creating an invoice RU",
        "Uploading a bank statement",
        "Uploading a bank statement RU",
    ]
    assert world.db.get("SELECT content FROM knowledge WHERE title = 'Creating an invoice'") == {
        "content": "About: Creating an invoice\n\n# Creating an invoice\n"
        "Open EDO, then Drafts, and press Create. Choose the buyer by its TIN."
    }


async def test_copying_again_follows_the_changes_and_keeps_what_was_set_in_the_dashboard(world):
    await world.connect()
    invoice = world.db.get("SELECT id FROM knowledge WHERE title = 'Creating an invoice'")["id"]
    await world.server.admin("PATCH", f"/knowledge/{invoice}", {"priority": 4})
    own = {"kind": "qa", "title": "Own", "content": "Own answer", "priority": 1, "status": "published"}
    await world.server.admin("POST", f"{world.at}/knowledge", own)
    world.cfo.articles[0]["content_en"] = "<p>Now it is under Outgoing.</p>"
    del world.cfo.articles[1]
    assert (await world.connect())["articles"] == 1
    assert world.db.get("SELECT id, priority, content FROM knowledge WHERE title = 'Creating an invoice'") == {
        "id": invoice,
        "priority": 4,
        "content": "About: Creating an invoice\n\nNow it is under Outgoing.",
    }
    await world.server.admin("DELETE", f"{world.at}/cfo")
    assert world.db.all("SELECT title FROM knowledge") == [{"title": "Own"}]


@pytest.mark.parametrize(("status", "articles"), [(500, None), (200, [])], ids=["an error", "an empty list"])
async def test_the_copies_stay_when_the_knowledge_base_gives(world, status, articles):
    await world.connect()
    world.cfo.knowledge = status
    if articles is not None:
        world.cfo.articles = articles
    after = await world.connect()
    assert (after["connected"], after["articles"], after["error"]) == (True, 2, "cfo_knowledge")


async def test_a_question_is_answered_with_the_article_in_the_persons_language(world):
    await world.connect()
    answer = await world.ask()
    assert (answer["covered"], answer["tour"], answer["operator"]) == (True, None, "none")
    assert answer["articles"] == [
        {
            "id": "6",
            "title": "Creating an invoice",
            "summary": "About: Creating an invoice",
            "section": "Getting started",
        }
    ]
    # Found in one language, named in the other. Not in Uzbek, so the one that was used.
    russian = (await world.ask(lang="ru"))["articles"][0]
    assert (russian["id"], russian["title"], russian["section"]) == ("6", "Creating an invoice RU", "Начало работы")
    uzbek = (await world.ask(lang="uz"))["articles"][0]
    assert (uzbek["id"], uzbek["title"]) == ("6", "Creating an invoice")
    assert world.db.get("SELECT page_url FROM conversations LIMIT 1") == {"page_url": "/account/edo/drafts"}


async def test_only_a_signed_in_person_of_a_connected_app_is_answered(world):
    async def status(body: dict | None = None, **headers: str) -> int:
        return (await world.send(body, **headers)).status_code

    assert await status() == 503
    await world.connect()
    assert await status(authorization="") == 401
    assert await status(authorization="Bearer stolen") == 401
    assert await status({"api": "https://evil.example.com"}) == 400
    assert world.cfo.asked == ["Bearer stolen"]
    world.cfo.profile = 500
    assert await status() == 502
    assert world.db.all("SELECT id FROM conversations") == []
    await world.server.admin("PATCH", world.at, {"allowed_origins": "app.cfo.uz"})
    assert await status(origin="https://evil.example.com") == 403


async def test_a_token_is_checked_once_and_a_persons_questions_are_counted_across_tokens(world):
    await world.connect()
    for _ in range(29):
        assert (await world.send()).status_code == 200
    assert len(world.cfo.asked) == 1
    assert (await world.send(authorization="Bearer good-2")).status_code == 200
    assert (await world.send(authorization="Bearer good-2")).status_code == 429


async def test_an_operators_reply_reaches_the_app_and_the_ai_stays_out_until_it_is_handed_back(world):
    await world.connect()
    first = await world.ask(question="weather forecast")
    assert (first["covered"], first["operator"]) == (False, "waiting")
    conversation = first["conversation"]
    await world.server.admin("POST", f"/conversations/{conversation}/reply", {"text": "Hi, this is Aziz"})
    during = await world.ask(conversation=conversation)
    assert during["conversation"] == conversation
    assert (during["operator"], during["covered"], during["answer"]) == ("active", False, "")

    everything = (await world.read(conversation)).json()
    assert everything["operator"] == "active"
    assert [message["from"] for message in everything["messages"]] == ["user", "assistant", "operator", "user"]
    later = (await world.read(conversation, everything["messages"][1]["id"])).json()
    assert later["messages"][0]["text"] == "Hi, this is Aziz"

    await world.server.admin("PATCH", f"/conversations/{conversation}", {"mode": "ai"})
    after = await world.ask(conversation=conversation)
    assert (after["covered"], after["operator"]) == (True, "none")
    other = await world.server.admin("POST", "/assistants", {"name": "Other"})
    assert (await world.read(conversation, key=other["public_key"])).status_code == 404


@pytest.mark.parametrize("claude", [FakeClaude()])
async def test_claude_gets_the_walkthroughs_and_the_page_but_no_long_numbers(world, claude):
    await world.connect()
    invoice = world.db.get("SELECT id FROM knowledge WHERE title = 'Creating an invoice'")["id"]
    claude.responses = [
        says(
            {
                "reply": "Open Drafts.",
                "answered": True,
                "needs_operator": False,
                "source_ids": [invoice, "made-up"],
                "task_id": task,
            }
        )
        for task in ("invoice-draft", "none")
    ]
    answer = await world.ask(question="invoice for TIN 301 234 567, form 2")
    assert (answer["answer"], answer["tour"]) == ("Open Drafts.", "invoice-draft")
    assert [article["id"] for article in answer["articles"]] == ["6"]
    request = claude.requests[0]
    asked = request["messages"][-1]["content"]
    assert "invoice for TIN [number], form 2" in asked
    assert "invoice-draft: Create an invoice draft." in asked
    assert '"address":"/account/edo/drafts"' in asked
    assert "About this chat" in request["system"][0]["text"]
    schema = request["output_config"]["format"]["schema"]
    assert schema["properties"]["task_id"]["enum"] == ["none", "invoice-draft", "add-employee"]
    assert "task_id" in schema["required"]
    everything = json.dumps(claude.requests, ensure_ascii=False)
    assert not re.search("good-1|123456789|Example LLC|301 234", everything)
    assert "301" not in world.db.get("SELECT content FROM messages")["content"]
    assert (await world.ask())["tour"] is None


async def test_the_browser_of_another_site_may_ask_with_a_token(world):
    headers = {
        "origin": "http://localhost:3000",
        "access-control-request-method": "POST",
        "access-control-request-headers": "authorization,content-type",
    }
    answer = await world.server.call("OPTIONS", "/guide/chat", headers=headers)
    assert answer.headers["access-control-allow-origin"] == "*"
    assert "authorization" in answer.headers["access-control-allow-headers"]
    # The browser must be able to read an error too.
    refused = await world.send(authorization="")
    assert refused.headers["access-control-allow-origin"] == "*"


def test_long_numbers_are_masked_and_short_ones_stay():
    text = "PINFL 12345678901234, 10 000 000 so'm, 2026, 3 people"
    assert mask_numbers(text) == "PINFL [number], [number] so'm, 2026, 3 people"


def test_long_answers_end_with_a_whole_sentence():
    text = "One sentence here. " * 50
    assert shorten("short") == "short"
    assert shorten(text).endswith("sentence here.")
    assert len(shorten(text)) <= 700
    assert len(shorten("x" * 900)) == 700


def test_articles_below_other_articles_are_read_and_a_hidden_section_isnt():
    node = {"title_en": "A", "content_en": "<p>a</p>"}

    def tree(published: bool) -> dict:
        below = {"id": 2, **node, "children": [{"id": "3", **node}]}
        return {"results": [{"id": 1, "published": published, "title_en": "S", "children": [below]}]}

    assert [article.article_id for article in read_articles(tree(True))] == ["2", "3"]
    assert read_articles(tree(False)) == []
