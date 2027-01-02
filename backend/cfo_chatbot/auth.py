"""Who may use the dashboard: the owner with the main password, and staff with a login of their own."""

import asyncio
import hashlib
import hmac
import secrets
import time
import unicodedata
from base64 import urlsafe_b64encode
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass

from .db import Db, Row

SESSION_SECONDS = 7 * 24 * 60 * 60

# Each hash takes 32 MB for a moment, so there are only a few at a time.
_hashing = ThreadPoolExecutor(4, "password")


def encode(data: bytes) -> str:
    return urlsafe_b64encode(data).rstrip(b"=").decode()


def _same(a: str, b: str) -> bool:
    return hmac.compare_digest(a.encode(), b.encode())


def _hash(password: str, salt: str) -> str:
    # OWASP's settings for scrypt.
    key = hashlib.scrypt(
        unicodedata.normalize("NFC", password).encode(),
        salt=salt.encode(),
        n=2**15,
        r=8,
        p=3,
        maxmem=64 * 1024 * 1024,
        dklen=32,
    )
    return f"{salt}:{encode(key)}"


async def hash_password(password: str, salt: str | None = None) -> str:
    salt = salt or encode(secrets.token_bytes(16))
    return await asyncio.get_running_loop().run_in_executor(_hashing, _hash, password, salt)


async def _check_password(password: str, stored: str) -> bool:
    return _same(await hash_password(password, stored.split(":")[0]), stored)


@dataclass(frozen=True)
class User:
    id: str
    name: str
    role: str
    """owner, manager or operator. The owner has the main password and no account of their own."""


OWNER = User("", "", "owner")


class Auth:
    """
    Stateless sessions: a signed expiry time, and for staff also whose it is. Changing the main password
    ends them all; a new password for a member of staff, or removing them, ends theirs.
    """

    def __init__(self, db: Db, password: str = ""):
        self._db = db
        self._password = password or secrets.token_urlsafe(9)
        if not password:
            print(f"\nADMIN_PASSWORD is not set. Password for this run: {self._password}\n", flush=True)
        self._key = hashlib.sha256(f"session:{self._password}".encode()).digest()

    def _sign(self, *parts: str) -> str:
        return encode(hmac.digest(self._key, ".".join(parts).encode(), "sha256"))

    def _staff(self, staff_id: str) -> Row | None:
        return self._db.get("SELECT * FROM staff WHERE id = ?", staff_id)

    async def login(self, login: str, password: str) -> str | None:
        """Gives a session. Without a login it is the owner who signs in."""
        if not login:
            return self.session() if _same(password, self._password) else None
        staff = self._db.get("SELECT * FROM staff WHERE login = ?", login.lower())
        # The same work for a login that doesn't exist, so that the time it takes doesn't tell.
        right = await _check_password(password, staff["password"] if staff else "none:none")
        return self.session(staff) if staff and right else None

    def session(self, staff: Row | None = None) -> str:
        expires = str(int((time.time() + SESSION_SECONDS) * 1000))
        if not staff:
            return f"{expires}.{self._sign(expires)}"
        return f"{expires}.{staff['id']}.{self._sign(expires, staff['id'], staff['password'])}"

    def user(self, token: str) -> User | None:
        """Whose session it is. None if it has expired or was never given out."""
        expires, *rest = token.split(".")
        if not (expires.isascii() and expires.isdecimal()) or int(expires) <= time.time() * 1000:
            return None
        if len(rest) == 1:
            return OWNER if _same(rest[0], self._sign(expires)) else None
        if len(rest) != 2:
            return None
        staff = self._staff(rest[0])
        if not staff or not _same(rest[1], self._sign(expires, staff["id"], staff["password"])):
            return None
        return User(staff["id"], staff["name"], staff["role"])

    async def change_password(self, staff_id: str, current: str, new: str) -> str | None:
        """Gives a member of staff a new password of their own choice, and the session to go on with."""
        staff = self._staff(staff_id)
        if not staff or not await _check_password(current, staff["password"]):
            return None
        password = await hash_password(new)
        self._db.update("staff", staff_id, {"password": password})
        return self.session({"id": staff_id, "password": password})


class RateLimiter:
    """Fixed-window limiter. In memory, so it covers one server process."""

    def __init__(self, limit: int, seconds: float):
        self._limit = limit
        self._seconds = seconds
        self._hits: dict[str, tuple[int, float]] = {}

    def allow(self, key: str) -> bool:
        moment = time.monotonic()
        if len(self._hits) > 10_000:
            self._hits = {k: hit for k, hit in self._hits.items() if hit[1] >= moment}
        count, ends = self._hits.get(key, (0, 0.0))
        if ends < moment:
            count, ends = 0, moment + self._seconds
        self._hits[key] = (count + 1, ends)
        return count < self._limit
