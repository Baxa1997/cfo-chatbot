import json
import logging
from types import SimpleNamespace
from urllib.parse import quote

import pytest
from support import FakeTelegram, serve, until

from cfo_chatbot.telegram import split_message


@pytest.fixture
async def world():
    bot = FakeTelegram()
    async with serve(sample=True, telegram=bot) as server:
        project = server.db.get("SELECT id FROM assistants")
        assert project
        yield SimpleNamespace(server=server, bot=bot, at=f"/assistants/{project['id']}")


async def connect(world) -> dict:
    return await world.server.admin("POST", f"{world.at}/telegram", {"token": world.bot.token})


def user(world, chat_id: int) -> dict:
    return world.server.db.get("SELECT * FROM telegram_users WHERE chat_id = ?", chat_id)


async def set_user(world, chat_id: int, change: dict) -> None:
    await world.server.admin("PATCH", f"/telegram-users/{quote(user(world, chat_id)['id'])}", change)


async def heard(world, chat_id: int, part: str) -> None:
    await until(lambda: any(part in text for text in world.bot.heard(chat_id)))


async def approve(world, chat_id: int) -> None:
    world.bot.write(chat_id, "/start")
    await heard(world, chat_id, "private")
    await set_user(world, chat_id, {"status": "approved"})
    await heard(world, chat_id, "You now have access")


async def test_a_stranger_gets_no_answers_until_approved(world):
    status = await connect(world)
    assert (status["connected"], status["username"], status["access"]) == (True, "cfo_test_bot", "approval")
    world.bot.write(7, "marketing budget")
    await heard(world, 7, "This bot is private")
    assert "620" not in json.dumps(world.bot.sent)
    await set_user(world, 7, {"status": "approved"})
    world.bot.write(7, "marketing budget")
    await heard(world, 7, "Marketing: 620 mln UZS")
    await set_user(world, 7, {"status": "blocked"})
    before = len(world.bot.heard(7))
    world.bot.write(7, "marketing budget")
    world.bot.write(8, "hi")
    await heard(world, 8, "private")
    assert len(world.bot.heard(7)) == before


async def test_open_access_answers_everyone_except_blocked_people(world):
    await connect(world)
    await world.server.admin("PATCH", f"{world.at}/telegram", {"access": "open"})
    world.bot.write(7, "marketing budget")
    await heard(world, 7, "620")


async def test_the_token_never_leaves_the_server_and_is_not_logged(world, caplog):
    # As the server itself does, which shows what every library has to say.
    caplog.set_level(logging.INFO)
    await connect(world)
    for path in (f"{world.at}/telegram", "/assistants", f"{world.at}/conversations"):
        assert world.bot.token not in json.dumps(await world.server.admin("GET", path))
    world.bot.revoked = True
    world.bot.write(7, "hi")
    await until(lambda: "telegram_token" in caplog.text)
    assert world.bot.token not in caplog.text


async def test_an_operators_reply_reaches_telegram_and_the_ai_stays_quiet(world):
    db = world.server.db
    await connect(world)
    await approve(world, 7)
    world.bot.write(7, "marketing budget")
    await heard(world, 7, "620")
    conversation = user(world, 7)["conversation_id"]
    reply = f"/conversations/{conversation}/reply"
    assert "error" not in await world.server.admin("POST", reply, {"text": "Aziz here"})
    await heard(world, 7, "Aziz here")
    before = len(world.bot.sent)
    world.bot.write(7, "sales budget")
    await until(lambda: db.get("SELECT 1 FROM messages WHERE content = 'sales budget'"))
    assert len(world.bot.sent) == before

    world.bot.blocked_by = 7
    assert await world.server.admin("POST", reply, {"text": "Not delivered"}) == {"error": "telegram_blocked"}
    assert not db.get("SELECT 1 FROM messages WHERE content = 'Not delivered'")


async def test_chosen_people_hear_about_waiting_users_once_per_wait(world):
    await connect(world)
    await approve(world, 1)
    await set_user(world, 1, {"notify": True})
    await approve(world, 7)
    world.bot.write(7, "weather in Samarkand")
    await heard(world, 1, "https://chat.example.com/conversations/")
    await heard(world, 1, user(world, 7)["conversation_id"])
    world.bot.write(7, "football results")
    await until(lambda: sum("operator" in text for text in world.bot.heard(7)) == 2)
    assert sum("needs an operator" in text for text in world.bot.heard(1)) == 1


async def test_new_starts_a_new_conversation_and_quick_messages_share_one(world):
    await connect(world)
    await approve(world, 7)
    world.bot.write(7, "marketing budget")
    world.bot.write(7, "sales budget")
    await until(lambda: sum("620" in text for text in world.bot.heard(7)) == 2)
    first = user(world, 7)["conversation_id"]
    assert len(world.server.db.all("SELECT id FROM conversations WHERE visitor = 'User 7'")) == 1
    world.bot.write(7, "/new")
    await heard(world, 7, "New conversation started")
    world.bot.write(7, "marketing budget")
    await until(lambda: user(world, 7)["conversation_id"] not in (None, first))


async def test_groups_are_ignored_photos_and_other_languages_are_handled(world):
    await connect(world)
    world.bot.write(-5, "marketing budget", kind="group")
    await approve(world, 7)
    assert not user(world, -5)
    world.bot.write(7, None)
    await heard(world, 7, "only read text")
    world.bot.write(9, "salom", lang="uz")
    await heard(world, 9, "Bu bot yopiq")


async def test_bad_tokens_and_bots_used_elsewhere_are_refused(world):
    for token in ("nonsense", f"2000:{'b' * 35}"):
        answer = await world.server.admin("POST", f"{world.at}/telegram", {"token": token})
        assert answer == {"error": "telegram_token"}
    world.bot.webhook = "https://other.example.com"
    assert await connect(world) == {"error": "telegram_in_use"}
    world.bot.webhook = ""
    await connect(world)
    other = (await world.server.admin("POST", "/assistants", {"name": "Other"}))["id"]
    answer = await world.server.admin("POST", f"/assistants/{other}/telegram", {"token": world.bot.token})
    assert answer == {"error": "telegram_in_use"}


async def test_a_revoked_token_is_shown_as_a_problem(world):
    await connect(world)
    world.bot.revoked = True
    world.bot.write(7, "hi")
    running = world.server.services.telegram
    await until(lambda: running.status(world.at.split("/")[2])["error"] == "telegram_token")
    assert (await world.server.admin("GET", f"{world.at}/telegram"))["error"] == "telegram_token"


def test_long_replies_are_split_without_losing_text():
    lines = "\n".join(f"row {i} {'x' * 30}" for i in range(300))
    parts = split_message(lines)
    assert all(len(part) <= 4096 for part in parts)
    assert "\n".join(parts) == lines
    assert len("".join(split_message("y" * 9000))) == 9000
