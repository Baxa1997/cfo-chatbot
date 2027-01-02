from types import SimpleNamespace
from urllib.parse import quote

import pytest
from support import PASSWORD as MAIN_PASSWORD
from support import Server, serve

from cfo_chatbot.db import now

PASSWORD = "a long password"


def add_project(server: Server, name: str) -> dict[str, str]:
    """A project with one of everything in it."""
    db = server.db
    project = db.create_assistant(name=name)["id"]

    def row(table: str, **values) -> str:
        db.insert(table, {"id": f"{table} of {name}", "assistant_id": project, **values})
        return f"{table} of {name}"

    at = {"created_at": now()}
    return {
        "assistants": project,
        "conversations": row("conversations", visitor="x", lang="en", updated_at=now(), **at),
        "knowledge": row("knowledge", kind="text", title=name, content="secret", updated_at=now()),
        "leads": row("leads", name="x", contact="x", request="x", status="new", **at),
        "telegram-users": row("telegram_users", chat_id=1, name="x", username="x", lang="en", **at),
        "tests": row("test_questions", question="q", **at),
    }


@pytest.fixture
async def world():
    async with serve() as server:
        yield SimpleNamespace(server=server, mine=add_project(server, "Mine"), other=add_project(server, "Other"))


async def hire(world, role: str, login: str | None = None):
    person = {
        "name": "Aziza", "login": login or role, "password": PASSWORD, "role": role,
        "projects": [world.mine["assistants"]],
    }  # fmt: skip
    listed = await world.server.admin("POST", "/staff", person)
    staff_id = listed[-1]["id"]
    # What signing in gives. Hashing a password takes time on purpose, so that is not done where it isn't tested.
    token = world.server.auth.session(world.server.db.get("SELECT * FROM staff WHERE id = ?", staff_id))
    return SimpleNamespace(id=staff_id, listed=listed, cookie=f"session={token}")


async def sign_in(world, login: str, password: str):
    return await world.server.call("POST", "/login", {"login": login, "password": password})


def requests(world, ids: dict[str, str]) -> list[tuple[str, str]]:
    """Every address of the dashboard's API, with the ids of one project put in."""
    found = []
    for path, methods in world.server.app.openapi()["paths"].items():
        if path.startswith("/api/admin/"):
            row_id = quote(ids.get(path.split("/")[3], "none"))
            parts = [row_id if part.startswith("{") else part for part in path.removeprefix("/api").split("/")]
            found += [(method.upper(), "/".join(parts)) for method in methods]
    return found


async def status_of(world, cookie: str, method: str, path: str) -> int:
    return (await world.server.call(method, path, None if method == "GET" else {}, cookie=cookie)).status_code


async def test_nothing_of_the_dashboard_can_be_reached_without_a_login(world):
    everything = requests(world, world.mine)
    assert len(everything) > 35
    for method, path in everything:
        for cookie in ("", "session=", "session=1.2.3"):
            assert await status_of(world, cookie, method, path) == 401, f"{method} {path}"
    assert await status_of(world, "", "GET", "/admin/") == 401


async def test_nothing_of_a_project_can_be_reached_by_people_who_only_work_in_another(world):
    cookie = (await hire(world, "manager")).cookie
    about = [
        (method, path)
        for method, path in requests(world, world.other)
        if path != "/admin/assistants" and not path.startswith("/admin/me")
    ]
    assert len(about) > 25
    for method, path in about:
        assert await status_of(world, cookie, method, path) in (403, 404), f"{method} {path}"
    assert world.server.db.get("SELECT 1 FROM assistants WHERE id = ?", world.other["assistants"])
    assert world.server.db.get("SELECT 1 FROM knowledge WHERE id = ?", world.other["knowledge"])


async def test_an_operator_has_the_conversations_and_the_requests_and_nothing_else(world):
    cookie = (await hire(world, "operator")).cookie
    opened = {
        f"{method} {path}"
        for method, path in requests(world, world.mine)
        if await status_of(world, cookie, method, path) != 403
    }
    at = f"/admin/assistants/{world.mine['assistants']}"
    conversation, lead = quote(world.mine["conversations"]), quote(world.mine["leads"])
    assert opened == {
        "GET /admin/assistants",
        f"GET {at}/overview",
        f"GET {at}/conversations",
        f"POST {at}/conversations/read",
        f"GET {at}/leads",
        f"GET {at}/leads.csv",
        f"GET /admin/conversations/{conversation}/messages",
        f"PATCH /admin/conversations/{conversation}",
        f"POST /admin/conversations/{conversation}/reply",
        f"PATCH /admin/leads/{lead}",
        "POST /admin/me/password",
    }


async def test_a_manager_runs_the_project_but_cant_add_or_delete_one_or_see_the_staff(world):
    cookie = (await hire(world, "manager")).cookie
    closed = {
        f"{method} {path}"
        for method, path in requests(world, world.mine)
        if await status_of(world, cookie, method, path) == 403
    }
    assert closed == {
        "POST /admin/assistants",
        f"DELETE /admin/assistants/{world.mine['assistants']}",
        "GET /admin/staff",
        "POST /admin/staff",
        "PATCH /admin/staff/none",
        "DELETE /admin/staff/none",
    }


async def test_an_address_that_nobody_has_decided_about_is_closed_to_staff(world):
    cookie = (await hire(world, "manager")).cookie
    at = f"/admin/assistants/{world.mine['assistants']}"
    for path in ("/admin/something-new", f"/admin/tests/{world.other['assistants']}", "/admin//", "/admin/"):
        assert await status_of(world, cookie, "GET", path) in (403, 404), path
    # The same address written in another way doesn't get around the check.
    for path in ("/admin/%73taff", "/admin/staff/", "//admin/staff", "/admin/me/../staff", f"{at}%2F..%2F..%2Fstaff"):
        assert await status_of(world, cookie, "GET", path) in (403, 404), path


async def test_people_see_their_own_projects_only(world):
    cookie = (await hire(world, "operator")).cookie
    seen = (await world.server.call("GET", "/admin/assistants", cookie=cookie)).json()
    assert [project["name"] for project in seen["assistants"]] == ["Mine"]
    assert seen["user"] == {"name": "Aziza", "role": "operator"}
    everything = await world.server.admin("GET", "/assistants")
    assert len(everything["assistants"]) == 2
    assert everything["user"]["role"] == "owner"


async def test_a_login_is_not_case_sensitive_and_a_password_is_never_given_back(world):
    [person] = (await hire(world, "operator", "Aziza@Example.uz")).listed
    assert (person["login"], person["projects"]) == ("aziza@example.uz", [world.mine["assistants"]])
    assert "password" not in person
    assert PASSWORD not in world.server.db.get("SELECT password FROM staff")["password"]
    assert (await sign_in(world, " AZIZA@example.uz ", PASSWORD)).status_code == 200
    assert (await sign_in(world, "aziza@example.uz", MAIN_PASSWORD)).status_code == 401
    assert (await sign_in(world, "nobody", PASSWORD)).status_code == 401
    assert (await sign_in(world, "", PASSWORD)).status_code == 401


async def test_a_login_cant_be_used_twice_and_a_short_password_is_refused(world):
    await hire(world, "operator", "aziza")
    person = {"name": "B", "login": "aziza", "password": PASSWORD, "role": "operator", "projects": []}
    assert await world.server.admin("POST", "/staff", person) == {"error": "login_taken"}
    short = {**person, "login": "b.b", "password": "short"}
    assert await world.server.admin("POST", "/staff", short) == {"error": "invalid_input"}
    assert len(await world.server.admin("GET", "/staff")) == 1


async def test_a_change_of_role_or_projects_counts_at_once(world):
    person = await hire(world, "operator")

    async def knowledge(ids: dict[str, str]) -> int:
        return await status_of(world, person.cookie, "GET", f"/admin/assistants/{ids['assistants']}/knowledge")

    assert await knowledge(world.mine) == 403
    change = {"role": "manager", "projects": [world.other["assistants"], "deleted"]}
    await world.server.admin("PATCH", f"/staff/{person.id}", change)
    assert await knowledge(world.mine) == 404
    assert await knowledge(world.other) == 200


async def test_a_new_password_or_leaving_ends_the_session(world):
    first, second = await hire(world, "operator", "first"), await hire(world, "operator", "second")

    async def status(cookie: str) -> int:
        return await status_of(world, cookie, "GET", "/admin/assistants")

    await world.server.admin("PATCH", f"/staff/{first.id}", {"password": "another password"})
    assert await status(first.cookie) == 401
    assert await status(second.cookie) == 200
    await world.server.admin("DELETE", f"/staff/{second.id}")
    assert await status(second.cookie) == 401
    assert await status(world.server.owner) == 200


async def test_people_change_their_own_password_and_stay_signed_in_where_they_did(world):
    cookie = (await hire(world, "operator")).cookie

    async def change(current: str, password: str, cookie: str = cookie):
        body = {"current": current, "password": password}
        return await world.server.call("POST", "/admin/me/password", body, cookie=cookie)

    assert (await change("not this one", "a new password")).json() == {"error": "wrong_password"}
    renewed = (await change(PASSWORD, "a new password")).headers["set-cookie"].split(";")[0]
    assert await status_of(world, renewed, "GET", "/admin/assistants") == 200
    assert await status_of(world, cookie, "GET", "/admin/assistants") == 401
    assert (await sign_in(world, "operator", "a new password")).status_code == 200
    assert (await change(MAIN_PASSWORD, PASSWORD, world.server.owner)).status_code == 403


async def test_a_session_cant_be_turned_into_someone_elses(world):
    person = await hire(world, "operator")
    boss = await hire(world, "manager", "boss")
    expires, _, signature = person.cookie.removeprefix("session=").split(".")
    for forged in (
        f"{expires}.{signature}",
        f"{expires}.{boss.id}.{signature}",
        f"{expires}9.{person.id}.{signature}",
        f"{expires}.{person.id}.",
        "..",
    ):
        assert await status_of(world, f"session={forged}", "GET", "/admin/assistants") == 401


async def test_guessing_a_password_is_slowed_down(world):
    await hire(world, "operator")
    for _ in range(10):
        await sign_in(world, "operator", "wrong")
    assert (await sign_in(world, "operator", PASSWORD)).status_code == 429
    assert (await sign_in(world, "", MAIN_PASSWORD)).status_code == 200
