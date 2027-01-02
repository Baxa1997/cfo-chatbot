"""Accounts for the people who work in the dashboard. Only the owner gets here: see access.py."""

from typing import Any

from fastapi import APIRouter

from ..auth import hash_password
from ..db import Row, new_id, now
from ..errors import ApiError
from .access import projects_of
from .common import Services
from .schemas import NewStaff, StaffChange


def staff_routes(services: Services) -> APIRouter:
    router = APIRouter(prefix="/api/admin/staff")
    db = services.db

    def people() -> list[Row]:
        rows = db.all("SELECT id, name, login, role, created_at FROM staff ORDER BY created_at")
        return [{**row, "projects": projects_of(db, row["id"])} for row in rows]

    async def save(staff_id: str, given: dict[str, Any], *, new: bool) -> None:
        projects = given.pop("projects", None)
        if "password" in given:
            given["password"] = await hash_password(given["password"])
        if db.get("SELECT 1 FROM staff WHERE login = ? AND id != ?", given.get("login", ""), staff_id):
            raise ApiError(400, "login_taken")
        with db.transaction():
            if new:
                db.insert("staff", {**given, "id": staff_id, "created_at": now()})
            else:
                db.update("staff", staff_id, given)
            if projects is not None:
                db.run("DELETE FROM staff_projects WHERE staff_id = ?", staff_id)
                for project in dict.fromkeys(projects):
                    # One that was deleted in the meantime is left out.
                    db.run("INSERT INTO staff_projects SELECT ?, id FROM assistants WHERE id = ?", staff_id, project)

    @router.get("")
    async def list_staff():
        return people()

    @router.post("")
    async def add_staff(given: NewStaff):
        await save(new_id(), given.given(), new=True)
        return people()

    @router.patch("/{staff_id}")
    async def change_staff(staff_id: str, given: StaffChange):
        services.one("staff", staff_id)
        await save(staff_id, given.given(), new=False)
        return people()

    @router.delete("/{staff_id}")
    async def remove_staff(staff_id: str):
        services.one("staff", staff_id)
        db.run("DELETE FROM staff WHERE id = ?", staff_id)
        return people()

    return router
