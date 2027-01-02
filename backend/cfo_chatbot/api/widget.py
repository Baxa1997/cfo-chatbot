"""The chat that is added to a project with a script tag."""

import json
import re

from fastapi import APIRouter, Request

from ..auth import RateLimiter
from ..chat import Incoming
from ..db import Row, new_id, now
from ..errors import ApiError
from .common import Services, after
from .schemas import WidgetLead, WidgetMessage


def _for_visitor(message: Row) -> Row:
    return {key: message[key] for key in ("id", "role", "content")}


def widget_routes(services: Services) -> APIRouter:
    router = APIRouter(prefix="/api/widget")
    db, chat = services.db, services.chat
    chat_limit = RateLimiter(20, 60)
    lead_limit = RateLimiter(5, 10 * 60)

    @router.get("/config")
    async def config(request: Request, key: str = ""):
        assistant = services.assistant_for_key(request, key)
        return {
            "name": assistant["name"],
            "welcome": assistant["welcome"],
            "color": assistant["color"],
            "lang": assistant["default_lang"],
            "leads": bool(assistant["leads_enabled"]),
        }

    # The conversation id is a random UUID that only the visitor's browser holds.
    @router.get("/conversations/{conversation_id}")
    async def conversation(request: Request, conversation_id: str, key: str = ""):
        found = chat.find(services.assistant_for_key(request, key), conversation_id)
        if not found:
            raise ApiError(404, "not_found")
        messages = db.all(
            "SELECT * FROM messages WHERE conversation_id = ? AND id > ? ORDER BY id", found["id"], after(request)
        )
        return {"messages": [_for_visitor(message) for message in messages]}

    @router.post("/messages")
    async def send_message(request: Request, message: WidgetMessage):
        assistant = services.assistant_for_key(request, message.key)
        if not chat_limit.allow(services.client_ip(request)):
            raise ApiError(429, "too_many_requests")
        context = json.dumps(message.context, ensure_ascii=False, separators=(",", ":")) if message.context else None
        if context and len(context) > 20_000:
            raise ApiError(413, "context_too_large")
        received = await chat.receive(
            assistant,
            Incoming(
                message.text,
                message.lang,
                conversation_id=message.conversationId,
                page=message.page if re.match(r"https?://", message.page, re.I) else "",
                page_context=context,
            ),
        )
        return {
            "conversationId": received.conversation_id,
            "messages": [_for_visitor(message) for message in received.messages],
        }

    @router.post("/leads")
    async def add_lead(request: Request, lead: WidgetLead):
        assistant = services.assistant_for_key(request, lead.key)
        if not assistant["leads_enabled"]:
            raise ApiError(403, "leads_disabled")
        if not lead_limit.allow(services.client_ip(request)):
            raise ApiError(429, "too_many_requests")
        if not (lead.name or lead.contact or lead.request):
            raise ApiError(400, "invalid_input")
        conversation = chat.find(assistant, lead.conversationId)
        db.insert(
            "leads",
            {
                "id": new_id(),
                "assistant_id": assistant["id"],
                "conversation_id": conversation["id"] if conversation else None,
                "name": lead.name,
                "contact": lead.contact,
                "request": lead.request,
                "status": "new" if lead.contact and lead.request else "incomplete",
                "created_at": now(),
            },
        )
        return {"ok": True}

    return router
