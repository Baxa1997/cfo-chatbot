"""What the parts of the API share."""

from dataclasses import dataclass
from urllib.parse import urlsplit

from fastapi import Request

from ..ai import Responder
from ..auth import Auth
from ..cfo import Cfo
from ..chat import Chat
from ..db import Db, Row
from ..errors import ApiError
from ..evals import Evals
from ..search import KnowledgeIndex
from ..telegram import Telegram


@dataclass
class Services:
    db: Db
    index: KnowledgeIndex
    responder: Responder
    chat: Chat
    telegram: Telegram
    cfo: Cfo
    evals: Evals
    auth: Auth
    secure_cookie: bool = False
    trust_proxy: bool = False

    def one(self, table: str, row_id: str) -> Row:
        row = self.db.get(f"SELECT * FROM {table} WHERE id = ?", row_id)
        if not row:
            raise ApiError(404, "not_found")
        return row

    def assistant_for_key(self, request: Request, key: str) -> Row:
        assistant = self.db.get("SELECT * FROM assistants WHERE public_key = ?", key)
        if not assistant:
            raise ApiError(404, "unknown_key")
        # A browser leaves Origin out of a same-origin GET.
        origin = request.headers.get("origin", f"{request.url.scheme}://{request.url.netloc}")
        if not origin_allowed(assistant["allowed_origins"], origin):
            raise ApiError(403, "origin_not_allowed")
        return assistant

    def client_ip(self, request: Request) -> str:
        if self.trust_proxy:
            # The last entry is the one our own proxy added.
            forwarded = request.headers.get("x-forwarded-for", "").rsplit(",", 1)[-1].strip()
            if forwarded:
                return forwarded
        return request.client.host if request.client else "unknown"


def _origin(address: str) -> tuple[str, str] | None:
    """The scheme with the host, and the host alone. The usual port is left out, as browsers do."""
    try:
        parts = urlsplit(address)
        port = parts.port
    except ValueError:
        return None
    if not parts.scheme or not parts.hostname:
        return None
    host = f"[{parts.hostname}]" if ":" in parts.hostname else parts.hostname
    if port and port != {"http": 80, "https": 443}.get(parts.scheme):
        host = f"{host}:{port}"
    return f"{parts.scheme}://{host}", host


def origin_allowed(allowed: str, origin: str) -> bool:
    entries = allowed.replace(",", " ").split()
    if not entries:
        return True
    asking = _origin(origin)
    if not asking:
        return False
    return any(
        (found := _origin(entry)) is not None and found[0] == asking[0]
        if "://" in entry
        else entry.lower() == asking[1]
        for entry in entries
    )


def after(request: Request) -> int:
    """The id of the last message that the browser has."""
    value = request.query_params.get("after", "")
    return int(value) if value.isascii() and value.isdecimal() and len(value) < 19 else 0
