"""Puts the parts of the server together."""

import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI

from .ai import Responder
from .api import Services, create_app
from .auth import Auth
from .cfo import Cfo
from .chat import Chat
from .config import load_settings
from .db import Db
from .embed import MODEL, LocalEmbedder
from .evals import Evals
from .sample import add_sample
from .search import KnowledgeIndex
from .telegram import Telegram

log = logging.getLogger(__name__)


def build() -> FastAPI:
    logging.basicConfig(level=logging.INFO, format="%(levelname)s: %(message)s")
    # The library under Claude's would write a line for every question.
    logging.getLogger("httpx2").setLevel(logging.WARNING)
    settings = load_settings()
    db = Db(settings.data_dir)
    embedder = (
        LocalEmbedder(MODEL, settings.data_dir / "models", settings.hf_endpoint) if settings.search_by_meaning else None
    )
    index = KnowledgeIndex(db, embedder)
    responder = Responder(index, model=settings.chat_model)
    chat = Chat(db, responder)
    telegram = Telegram(db, chat, api_url=settings.telegram_api_url, public_url=settings.public_url)
    cfo = Cfo(db, index, apis=settings.cfo_apis, knowledge_api=settings.cfo_knowledge_api)
    if settings.seed_sample and not db.get("SELECT 1 FROM assistants"):
        add_sample(db)
    services = Services(
        db=db,
        index=index,
        responder=responder,
        chat=chat,
        telegram=telegram,
        cfo=cfo,
        evals=Evals(db, index, responder),
        auth=Auth(db, settings.admin_password),
        secure_cookie=settings.public_url.startswith("https://"),
        trust_proxy=settings.trust_proxy,
    )

    @asynccontextmanager
    async def lifespan(_: FastAPI) -> AsyncIterator[None]:
        index.start()
        telegram.start_all()
        cfo.start()
        log.info("CFO chatbot: http://localhost:%s", settings.port)
        if not responder.live:
            log.info("Demo mode: no Claude credentials found, see .env.example.")
        yield
        await telegram.close()
        await cfo.close()
        if embedder:
            embedder.close()
        db.close()

    return create_app(services, site=Path("dist"), lifespan=lifespan)
