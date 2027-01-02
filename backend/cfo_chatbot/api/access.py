"""Who may make a request to the dashboard's API. Checked in one place, before every request."""

from ..auth import User
from ..db import Db
from ..errors import ApiError

# What an operator may use in a project: sections of /assistants/{id}. The rest is for its managers.
OPERATOR_SECTIONS = {"overview", "conversations", "leads", "leads.csv"}

# What belongs to a project but has an address of its own: the table, and who may use it.
PARTS = {
    "conversations": ("conversations", "operator"),
    "leads": ("leads", "operator"),
    "knowledge": ("knowledge", "manager"),
    "telegram-users": ("telegram_users", "manager"),
    "tests": ("test_questions", "manager"),
}


def projects_of(db: Db, staff_id: str) -> list[str]:
    return [row["id"] for row in db.all("SELECT assistant_id id FROM staff_projects WHERE staff_id = ?", staff_id)]


def check_access(db: Db, user: User, method: str, path: str) -> None:
    """
    Everything that isn't let through here is for the owner, so a new address is closed to staff until it
    is added. A project they have no part in looks as if it didn't exist.
    """
    if user.role == "owner":
        return
    forbidden, missing = ApiError(403, "forbidden"), ApiError(404, "not_found")
    # After "/api/admin/".
    kind, row_id, section = [*path.split("/")[3:], "", "", ""][:3]
    if kind == "me":
        return
    if kind == "assistants" and not row_id:
        if method == "GET":
            return
        raise forbidden

    project: str | None = row_id
    if kind in PARTS:
        table, needed = PARTS[kind]
        row = db.get(f"SELECT assistant_id FROM {table} WHERE id = ?", row_id)
        project = row["assistant_id"] if row else None
    elif kind == "assistants":
        needed = "operator" if section in OPERATOR_SECTIONS else "manager"
    else:
        raise forbidden
    if project not in projects_of(db, user.id):
        raise missing

    if kind == "assistants" and not section and method == "DELETE":
        raise forbidden
    if needed == "manager" and user.role != "manager":
        raise forbidden
