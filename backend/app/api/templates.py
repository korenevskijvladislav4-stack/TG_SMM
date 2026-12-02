"""Шаблоны быстрых ответов на комментарии — общие для команды."""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from ..db import get_session
from ..deps import ActiveUser, allowed_channel_ids, client_ip
from ..models import AppSetting, User
from ..services.audit import audit

router = APIRouter(prefix="/reply-templates", tags=["templates"])
KEY = "reply_templates"


class TemplateIn(BaseModel):
    title: str = Field(min_length=1, max_length=80)
    text: str = Field(min_length=1, max_length=4096)


class TemplatesIn(BaseModel):
    items: list[TemplateIn] = Field(max_length=100)


@router.get("")
async def list_templates(user: User = ActiveUser, session: AsyncSession = Depends(get_session)):
    row = await session.get(AppSetting, KEY)
    return {"items": (row.value or {}).get("items", []) if row else []}


@router.put("")
async def save_templates(body: TemplatesIn, request: Request, user: User = ActiveUser,
                         session: AsyncSession = Depends(get_session)):
    allowed = await allowed_channel_ids(session, user, "comments.moderate")
    if allowed is not None and not allowed:
        raise HTTPException(403, "Недостаточно прав для изменения шаблонов")
    value = {"items": [t.model_dump() for t in body.items]}
    row = await session.get(AppSetting, KEY)
    if row:
        row.value = value
    else:
        session.add(AppSetting(key=KEY, value=value))
    audit(session, user, "templates.updated", "settings", None, ip=client_ip(request), count=len(body.items))
    await session.commit()
    return value
