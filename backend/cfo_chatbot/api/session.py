"""Signing in to the dashboard and out of it, and a person's own password."""

from fastapi import APIRouter, Request, Response

from ..auth import SESSION_SECONDS, RateLimiter
from ..errors import ApiError
from .common import Services
from .schemas import Login, NewPassword

COOKIE = "session"


def session_routes(services: Services) -> APIRouter:
    router = APIRouter(prefix="/api")
    auth = services.auth
    login_limit = RateLimiter(10, 10 * 60)
    # A whole office may sign in from one address.
    address_limit = RateLimiter(50, 10 * 60)

    def start_session(response: Response, token: str) -> None:
        response.set_cookie(
            COOKIE, token, max_age=SESSION_SECONDS, httponly=True, samesite="strict", secure=services.secure_cookie
        )

    @router.post("/login")
    async def login(request: Request, response: Response, given: Login):
        ip = services.client_ip(request)
        if not address_limit.allow(ip) or not login_limit.allow(f"{ip} {given.login}"):
            raise ApiError(429, "too_many_requests")
        token = await auth.login(given.login, given.password)
        if not token:
            raise ApiError(401, "wrong_login" if given.login else "wrong_password")
        start_session(response, token)
        return {"ok": True}

    @router.post("/logout")
    async def logout(response: Response):
        response.delete_cookie(COOKIE)
        return {"ok": True}

    @router.post("/admin/me/password")
    async def change_password(request: Request, response: Response, given: NewPassword):
        user = request.state.user
        # The owner's is set on the server.
        if user.role == "owner":
            raise ApiError(403, "forbidden")
        if not login_limit.allow(f"password {user.id}"):
            raise ApiError(429, "too_many_requests")
        token = await auth.change_password(user.id, given.current, given.password)
        if not token:
            raise ApiError(400, "wrong_password")
        start_session(response, token)
        return {"ok": True}

    return router
