"""Errors that reach the browser as {"error": code}. The dashboard translates the codes."""

from starlette.exceptions import HTTPException


class ApiError(HTTPException):
    def __init__(self, status: int, code: str):
        super().__init__(status, code)
        self.code = code


class IngestError(ApiError):
    """A file or a page that can't be read."""

    def __init__(self, code: str):
        super().__init__(400, code)


class CfoError(ApiError):
    """Something is wrong between this server and CFO.uz."""

    def __init__(self, code: str):
        super().__init__(400, code)


class TelegramError(ApiError):
    """Something is wrong between this server and Telegram. It never holds the token."""

    def __init__(self, code: str):
        super().__init__(400, code)
