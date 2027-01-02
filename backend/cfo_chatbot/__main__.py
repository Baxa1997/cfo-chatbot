"""Starts the server: `python -m cfo_chatbot`."""

import argparse
from pathlib import Path

import uvicorn

from .config import load_settings


def main() -> None:
    parser = argparse.ArgumentParser(prog="cfo_chatbot")
    parser.add_argument("--reload", action="store_true", help="start again when the code changes, for development")
    reload = parser.parse_args().reload
    settings = load_settings()
    # One process only: the limits, the search and the Telegram bots live in its memory.
    uvicorn.run(
        "cfo_chatbot.main:build",
        factory=True,
        host=settings.host,
        port=settings.port,
        reload=reload,
        reload_dirs=[str(Path(__file__).parent)] if reload else None,
        log_level="warning",
        access_log=False,
        server_header=False,
        # Whether to trust X-Forwarded-For is decided by TRUST_PROXY.
        proxy_headers=False,
        timeout_graceful_shutdown=5,
    )


if __name__ == "__main__":
    main()
