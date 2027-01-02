"""The HTTP API, and the files of the dashboard and the chat."""

import logging
import mimetypes
from pathlib import Path
from typing import Any

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from starlette.datastructures import Headers, MutableHeaders
from starlette.exceptions import HTTPException
from starlette.requests import cookie_parser
from starlette.responses import JSONResponse, Response
from starlette.staticfiles import StaticFiles
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from ..errors import ApiError
from .access import check_access
from .admin import admin_routes
from .common import Services
from .guide import guide_routes
from .session import COOKIE, session_routes
from .staff import staff_routes
from .widget import widget_routes

__all__ = ["Services", "create_app"]

log = logging.getLogger(__name__)

MAX_BODY = 12_000_000
ALL_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"]

# Otherwise it depends on the computer. With this type the file's encoding is sent too, which the chat needs on
# sites that aren't in UTF-8.
mimetypes.add_type("text/javascript", ".js")


class _Gate:
    """Comes before every request to the API: its size, calls from other sites, and who may use the dashboard."""

    def __init__(self, app: ASGIApp, services: Services):
        self._app = app
        self._services = services

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or not scope["path"].startswith("/api/"):
            return await self._app(scope, receive, send)
        path: str = scope["path"]
        headers = Headers(scope=scope)
        # The chat runs on other sites. It uses no cookies, so any origin may call it;
        # origin_allowed() applies each assistant's own list.
        for_other_sites = path.startswith(("/api/widget/", "/api/guide/"))
        size = 0
        started = False

        async def receive_limited() -> Message:
            nonlocal size
            message = await receive()
            size += len(message.get("body", b""))
            if size > MAX_BODY:
                raise ApiError(413, "too_large")
            return message

        async def send_open(message: Message) -> None:
            nonlocal started
            if message["type"] == "http.response.start":
                started = True
                if for_other_sites:
                    MutableHeaders(scope=message)["access-control-allow-origin"] = "*"
            await send(message)

        response: Response
        try:
            if for_other_sites and scope["method"] == "OPTIONS":
                allowed = {
                    "access-control-allow-methods": "GET, POST",
                    "access-control-allow-headers": headers.get("access-control-request-headers", ""),
                    "access-control-max-age": "86400",
                }
                return await Response(status_code=204, headers=allowed)(scope, receive, send_open)
            if int(headers.get("content-length") or 0) > MAX_BODY:
                raise ApiError(413, "too_large")
            if path.startswith("/api/admin/"):
                user = self._services.auth.user(cookie_parser(headers.get("cookie", "")).get(COOKIE, ""))
                if not user:
                    raise ApiError(401, "login_required")
                check_access(self._services.db, user, scope["method"], path)
                scope.setdefault("state", {})["user"] = user
            return await self._app(scope, receive_limited, send_open)
        except ApiError as error:
            response = JSONResponse({"error": error.code}, error.status_code)
        except Exception:
            log.exception("A request failed: %s %s", scope["method"], path)
            response = JSONResponse({"error": "server_error"}, 500)
        if not started:
            await response(scope, receive, send_open)


class _Site(StaticFiles):
    """The built dashboard. Its addresses, like /settings, are all the same page."""

    async def get_response(self, path: str, scope: Scope) -> Response:
        try:
            response = await super().get_response(path, scope)
        except HTTPException as error:
            if error.status_code != 404:
                raise
            path = "index.html"
            response = await super().get_response(path, scope)
        # The names of these files change with what is in them. Everything else is asked for again.
        lasting = path.startswith("assets/")
        response.headers["cache-control"] = "public, max-age=31536000, immutable" if lasting else "no-cache"
        return response


def create_app(services: Services, *, site: Path | None = None, lifespan: Any = None) -> FastAPI:
    """`site`: the folder with the built dashboard."""
    app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None, redirect_slashes=False)
    app.add_middleware(_Gate, services=services)

    @app.exception_handler(HTTPException)
    async def http_error(_: Request, error: HTTPException) -> JSONResponse:
        code = error.code if isinstance(error, ApiError) else "invalid_input"
        return JSONResponse({"error": code}, error.status_code)

    @app.exception_handler(RequestValidationError)
    async def invalid(_: Request, __: RequestValidationError) -> JSONResponse:
        return JSONResponse({"error": "invalid_input"}, 400)

    for routes in (widget_routes, guide_routes, session_routes, admin_routes, staff_routes):
        app.include_router(routes(services))

    @app.api_route("/api", methods=ALL_METHODS, include_in_schema=False)
    @app.api_route("/api/{path:path}", methods=ALL_METHODS, include_in_schema=False)
    async def unknown():
        raise ApiError(404, "not_found")

    if site and site.is_dir():
        app.mount("/", _Site(directory=site, html=True))
    return app
