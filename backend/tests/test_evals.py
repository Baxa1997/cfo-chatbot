import asyncio
from types import SimpleNamespace

import pytest
from support import FakeClaude, says

from cfo_chatbot.ai import Responder
from cfo_chatbot.db import Db, now
from cfo_chatbot.evals import QUESTION_LIMIT, Evals
from cfo_chatbot.search import KnowledgeIndex


def text_of(request: dict) -> str:
    return str(request["messages"])


def is_judge(request: dict) -> bool:
    return "<right_answer>" in text_of(request)


def found(reply: str) -> dict:
    return {"reply": reply, "answered": True, "needs_operator": False, "source_ids": []}


MISSING = {"reply": "I don't know.", "answered": False, "needs_operator": True, "source_ids": []}


def play(answer, judge=lambda request: {"passed": True, "reason": "Same."}) -> FakeClaude:
    """Claude, played by two functions: one writes the answers, the other compares them."""
    return FakeClaude(respond=lambda request: says(judge(request) if is_judge(request) else answer(request)))


def down(*_):
    raise RuntimeError("down")


class World(SimpleNamespace):
    async def run(self, app_help: bool = False) -> dict:
        task = self.evals.start(self.project, "en", app_help)
        assert task
        await task
        return self.evals.status(self.project["id"])

    def add(self, question: str, expected: str = "", known: bool = True) -> bool:
        return self.evals.add(self.project["id"], [{"question": question, "expected": expected, "known": known}])

    def status(self) -> dict:
        return self.evals.status(self.project["id"])


def set_up(claude: FakeClaude | None = None) -> World:
    db = Db(None)
    project = db.create_assistant(name="Shop", default_lang="en")
    db.insert(
        "knowledge",
        {
            "id": "k",
            "assistant_id": project["id"],
            "kind": "text",
            "title": "Returns",
            "status": "published",
            "updated_at": now(),
            "content": "Goods can be returned within 10 days.",
        },
    )
    index = KnowledgeIndex(db)
    responder = Responder(index, claude)
    return World(db=db, index=index, responder=responder, project=project, evals=Evals(db, index, responder))


def outcomes(status: dict) -> list[tuple[str, str]]:
    return [(question["result"]["status"], question["result"]["code"]) for question in status["questions"]]


async def test_an_answer_is_compared_with_the_right_one():
    wrong = {"passed": False, "reason": "10 days, not 14."}
    right = {"passed": True, "reason": "Same."}
    claude = play(lambda _: found("Within 10 days."), lambda request: wrong if "14 days" in text_of(request) else right)
    world = set_up(claude)
    world.add("How long can I return goods?", "10 days")
    world.add("How long is the return period?", "14 days")
    status = await world.run()
    assert [question["result"] for question in status["questions"]] == [
        {"status": "passed", "code": "", "note": "Same.", "answer": "Within 10 days.", "sources": []},
        {"status": "failed", "code": "", "note": "10 days, not 14.", "answer": "Within 10 days.", "sources": []},
    ]
    [run] = status["runs"]
    assert (run["total"], run["done"], run["passed"]) == (2, 2, 1)
    assert run["finished_at"]
    assert len(claude.requests) == 4


async def test_what_the_documents_dont_cover_must_be_left_unanswered_and_the_other_way_round():
    claude = play(lambda request: found("Sunny.") if "weather" in text_of(request) else MISSING)
    world = set_up(claude)
    world.add("What is the weather?", "ignored", False)
    world.add("Who is the president?", "", False)
    world.add("How long can I return goods?", "10 days")
    status = await world.run()
    assert outcomes(status) == [("failed", "answered_unknown"), ("passed", ""), ("failed", "no_answer")]
    assert status["questions"][0]["expected"] == ""
    # Nothing of this needs comparing.
    assert not any(map(is_judge, claude.requests))


async def test_when_claude_cant_be_asked_that_is_neither_right_nor_wrong():
    world = set_up(play(lambda request: down() if "weather" in text_of(request) else found("10 days."), down))
    world.add("What is the weather?", "", False)
    world.add("How long can I return goods?", "10 days")
    status = await world.run()
    assert outcomes(status) == [("unchecked", "unavailable"), ("unchecked", "unavailable")]
    assert (status["runs"][0]["done"], status["runs"][0]["passed"]) == (2, 0)


async def test_without_claude_it_says_what_it_could_not_check():
    world = set_up()
    world.add("goods returned within days", "10 days")
    world.add("goods returned within days")
    world.add("zebra", "", False)
    status = await world.run()
    assert status["live"] is False
    assert outcomes(status) == [("unchecked", "no_claude"), ("passed", "found_only"), ("passed", "")]


async def test_an_answer_that_got_worse_is_pointed_out_also_after_it_could_not_be_checked():
    verdicts = [lambda: {"passed": True, "reason": ""}, down] + [lambda: {"passed": False, "reason": ""}] * 2
    world = set_up(play(lambda _: found("10 days."), lambda _: verdicts.pop(0)()))
    world.add("How long can I return goods?", "10 days")
    assert [(await world.run())["questions"][0]["worse"] for _ in range(4)] == [False, False, True, False]


async def test_a_changed_question_has_to_be_checked_again():
    world = set_up(play(lambda _: found("10 days.")))
    world.add("How long can I return goods?", "10 days")
    [question] = (await world.run())["questions"]
    world.evals.change(question["id"], {"question": "How long?", "expected": "10 days", "known": True})
    [changed] = world.status()["questions"]
    assert (changed["question"], changed["worse"]) == ("How long?", False)
    assert "result" not in changed


async def test_one_run_at_a_time_and_a_question_deleted_during_it_is_left_out_of_the_score():
    gate = asyncio.Event()

    async def respond(_: dict) -> dict:
        await gate.wait()
        return says(found("10 days."))

    world = set_up(FakeClaude(respond=respond))
    assert world.evals.start(world.project, "en", False) is None
    world.add("First?")
    world.add("Second?")
    running = world.evals.start(world.project, "en", False)
    assert running
    assert world.evals.start(world.project, "en", False) is None
    world.db.run("DELETE FROM test_questions WHERE question = 'First?'")
    gate.set()
    await running
    [run] = world.status()["runs"]
    assert (run["total"], run["done"], run["passed"]) == (1, 1, 1)


async def test_deleting_the_assistant_during_a_run_does_no_harm(caplog):
    world = set_up(play(lambda _: found("10 days.")))
    world.add("First?")
    running = world.evals.start(world.project, "en", False)
    assert running
    world.db.run("DELETE FROM assistants WHERE id = ?", world.project["id"])
    await running
    assert world.db.all("SELECT * FROM test_runs") == []
    assert not caplog.records


async def test_a_run_that_the_servers_stop_cut_short_is_forgotten_and_old_ones_are_not_kept_for_ever():
    world = set_up(play(lambda _: found("10 days.")))
    world.add("First?")
    for _ in range(22):
        await world.run()
    assert len(world.db.all("SELECT * FROM test_runs")) == 20
    world.db.insert("test_runs", {"assistant_id": world.project["id"], "total": 1, "started_at": now()})
    Evals(world.db, world.index, world.responder)
    assert world.db.all("SELECT * FROM test_runs WHERE finished_at = ''") == []


def test_there_is_a_limit_to_the_number_of_questions_and_nothing_is_added_beyond_it():
    world = set_up()
    many = [{"question": f"{i}?", "expected": "", "known": True} for i in range(QUESTION_LIMIT)]
    assert world.evals.add(world.project["id"], many)
    assert not world.add("One more?")
    assert len(world.status()["questions"]) == QUESTION_LIMIT


@pytest.mark.parametrize("app_help", [True, False])
async def test_the_questions_of_an_applications_chat_are_answered_the_way_its_users_get_them(app_help):
    claude = play(lambda _: found("Press Create."))
    world = set_up(claude)
    world.add("How do I create an invoice?")
    await world.run(app_help)
    assert ("About this chat" in str(claude.requests[0]["system"])) is app_help
