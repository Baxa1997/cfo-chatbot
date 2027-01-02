import json

import pytest
from support import PASSWORD, FakeClaude, Server, says, serve

from cfo_chatbot.api.admin import csv_cell
from cfo_chatbot.api.common import origin_allowed


@pytest.fixture
async def server():
    async with serve(sample=True) as server:
        yield server


def project_of(server: Server) -> dict:
    found = server.db.get("SELECT * FROM assistants")
    assert found
    return found


async def ask(server: Server, text: str, **extra) -> dict:
    return (
        await server.call("POST", "/widget/messages", {"key": "pk_demo", "lang": "en", "text": text, **extra})
    ).json()


async def test_the_dashboard_needs_a_login(server):
    assert (await server.call("GET", "/admin/assistants")).status_code == 401
    assert (await server.call("GET", "/admin/assistants", cookie="session=9999999999999.x")).status_code == 401
    assert (await server.call("POST", "/login", {"password": "wrong"})).status_code == 401
    answer = await server.call("POST", "/login", {"password": PASSWORD})
    cookie = answer.headers["set-cookie"]
    assert "HttpOnly" in cookie and "samesite=" in cookie.lower()
    assert (await server.call("GET", "/admin/assistants", cookie=cookie.split(";")[0])).status_code == 200


async def test_demo_mode_answers_from_the_knowledge_base_and_hands_over_what_it_cant_find(server):
    found = await ask(server, "marketing budget")
    assert "Marketing: 620 mln UZS" in found["messages"][1]["content"]
    missing = await ask(server, "weather forecast tomorrow", conversationId=found["conversationId"])
    assert missing["conversationId"] == found["conversationId"]
    assert "operator" in missing["messages"][1]["content"]
    [first, *_] = await server.admin("GET", f"/assistants/{project_of(server)['id']}/conversations")
    assert (first["id"], first["needs_operator"], first["unread"]) == (found["conversationId"], 1, 1)


async def test_an_operator_can_take_over_reply_and_hand_back(server):
    conversation = (await ask(server, "hello there"))["conversationId"]
    await server.admin("POST", f"/conversations/{conversation}/reply", {"text": "Hi, this is Aziz"})
    assert len((await ask(server, "marketing budget", conversationId=conversation))["messages"]) == 1
    poll = (await server.call("GET", f"/widget/conversations/{conversation}?key=pk_demo")).json()
    assert any(message["role"] == "operator" for message in poll["messages"])
    await server.admin("PATCH", f"/conversations/{conversation}", {"mode": "ai"})
    assert len((await ask(server, "marketing budget", conversationId=conversation))["messages"]) == 2


async def test_one_project_cannot_read_another_projects_conversation(server):
    conversation = (await ask(server, "marketing budget"))["conversationId"]
    other = await server.admin("POST", "/assistants", {"name": "Other"})
    answer = await server.call("GET", f"/widget/conversations/{conversation}?key={other['public_key']}")
    assert answer.status_code == 404


async def test_drafts_are_not_used_until_they_are_published(server):
    entry = await server.admin(
        "POST",
        f"/assistants/{project_of(server)['id']}/knowledge",
        {"kind": "text", "title": "Leasing", "content": "Leasing payment is 77 mln", "priority": 1, "status": "draft"},
    )
    assert "77" not in (await ask(server, "leasing payment"))["messages"][1]["content"]
    await server.admin("PATCH", f"/knowledge/{entry['id']}", {"status": "published"})
    assert "77" in (await ask(server, "leasing payment"))["messages"][1]["content"]
    await server.admin("DELETE", f"/knowledge/{entry['id']}")
    assert "77" not in (await ask(server, "leasing payment"))["messages"][1]["content"]


async def test_files_are_uploaded_into_the_knowledge_base(server):
    answer = await server.call(
        "POST",
        f"/admin/assistants/{project_of(server)['id']}/knowledge/file",
        cookie=server.owner,
        files={"file": ("ijara.csv", b"Oy,Ijara\nMay,15 mln")},
    )
    assert (answer.json()["kind"], answer.json()["content"]) == ("file", "Oy: May | Ijara: 15 mln")


async def test_allowed_sites_are_enforced(server):
    await server.admin("PATCH", f"/assistants/{project_of(server)['id']}", {"allowed_origins": "cfo.example.com"})

    async def status(origin: str) -> int:
        return (await server.call("GET", "/widget/config?key=pk_demo", headers={"origin": origin})).status_code

    assert await status("https://cfo.example.com") == 200
    assert await status("https://evil.example.com") == 403
    assert origin_allowed("https://a.com, b.com:8080", "http://b.com:8080")
    assert not origin_allowed("https://a.com", "http://a.com")
    assert origin_allowed("https://a.com:443/", "https://A.com")
    assert not origin_allowed("a.com", "null")


async def test_requests_are_collected_only_when_switched_on_and_flagged_when_incomplete(server):
    await server.call("POST", "/widget/leads", {"key": "pk_demo", "name": "A", "request": "Call me"})
    assert server.db.get("SELECT status FROM leads WHERE name = 'A'") == {"status": "incomplete"}
    await server.admin("PATCH", f"/assistants/{project_of(server)['id']}", {"leads_enabled": False})
    full = {"key": "pk_demo", "name": "B", "contact": "1", "request": "x"}
    assert (await server.call("POST", "/widget/leads", full)).status_code == 403


def test_a_cell_of_the_exported_table_is_never_a_formula():
    assert csv_cell('=HYPERLINK("x")') == '"\'=HYPERLINK(""x"")"'


async def test_chat_is_rate_limited(server):
    for _ in range(20):
        assert "error" not in await ask(server, "marketing budget")
    assert (await ask(server, "marketing budget"))["error"] == "too_many_requests"


async def test_the_overview_adds_up(server):
    overview = await server.admin("GET", f"/assistants/{project_of(server)['id']}/overview?days=30")
    assert len(overview["daily"]) == 30
    assert overview["answered"] < overview["replies"]
    assert overview["unanswered"]


async def test_what_cant_be_understood_is_refused(server):
    at = f"/admin/assistants/{project_of(server)['id']}"
    for change in ({"name": ""}, {"name": None}, {"color": "red"}, {"leads_enabled": 1}, {"default_lang": "de"}, []):
        answer = await server.call("PATCH", at, change, cookie=server.owner)
        assert (answer.status_code, answer.json()) == (400, {"error": "invalid_input"}), change
    broken = await server.call("PATCH", at, cookie=server.owner, content=b"{")
    assert (broken.status_code, broken.json()) == (400, {"error": "invalid_input"})
    unknown = await server.call("GET", "/nothing")
    assert (unknown.status_code, unknown.json()) == (404, {"error": "not_found"})


async def test_a_request_that_is_too_large_is_refused(server):
    big = b"x" * 12_000_001

    async def in_parts():
        for at in range(0, len(big), 1_000_000):
            yield big[at : at + 1_000_000]

    for content in (big, in_parts()):
        answer = await server.call("POST", "/widget/messages", content=content)
        assert (answer.status_code, answer.json()) == (413, {"error": "too_large"})


async def test_claude_can_search_again_and_its_sources_are_recorded():
    claude = FakeClaude()
    async with serve(sample=True, claude=claude) as server:
        budget = server.db.get("SELECT id FROM knowledge WHERE title LIKE 'Budget%'")
        assert budget
        search = {"type": "tool_use", "id": "t1", "name": "search_knowledge", "input": {"query": "marketing budget"}}
        source_ids = [budget["id"], "made-up"]
        claude.responses = [
            {"stop_reason": "tool_use", "content": [search]},
            says({"reply": "84% used.", "answered": True, "needs_operator": False, "source_ids": source_ids}),
        ]
        answer = await ask(server, "реклама", context={"openInvoice": 42})
        assert answer["messages"][1]["content"] == "84% used."
        sent = claude.requests[1]["messages"]
        assert '"openInvoice":42' in sent[-3]["content"]
        [result] = sent[-1]["content"]
        assert (result["tool_use_id"], result["is_error"]) == ("t1", False)
        assert "Marketing: 620 mln UZS" in result["content"]
        saved = await server.admin("GET", f"/conversations/{answer['conversationId']}/messages")
        assert saved[1]["sources"] == ["Budget 2026 by department"]


@pytest.mark.parametrize(
    "response",
    [
        {"stop_reason": "refusal", "content": []},
        {"stop_reason": "schema_enforcement_failed", "content": [{"type": "text", "text": "{"}]},
        {"stop_reason": "end_turn", "content": [{"type": "text", "text": "not json"}]},
    ],
    ids=lambda response: response["stop_reason"],
)
async def test_the_user_still_gets_a_reply_when_claude_fails(response):
    async with serve(sample=True, claude=FakeClaude(response)) as server:
        assert "operator" in (await ask(server, "anything"))["messages"][1]["content"]


async def test_what_is_sent_to_claude_is_plain_json():
    claude = FakeClaude(says({"reply": "Hi", "answered": True, "needs_operator": False, "source_ids": []}))
    async with serve(sample=True, claude=claude) as server:
        await ask(server, "Salom, qalaysiz?")
    [request] = claude.requests
    assert json.loads(json.dumps(request)) == request
    assert request["model"] == "claude-opus-5-6"
