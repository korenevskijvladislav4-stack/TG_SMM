"""Настройки, журнал действий, дашборд, webhook Telegram."""
from __future__ import annotations

import datetime as dt
from typing import Any

from fastapi import APIRouter, BackgroundTasks, Depends, Header, HTTPException, Query, Request
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from ..config import settings
from ..db import get_session
from ..deps import ActiveUser, AdminUser, allowed_channel_ids, check_channel, client_ip
from ..models import AiReport, AuditLog, Comment, Post, User, utcnow
from ..services import ai
from ..services.audit import audit
from ..services.runtime import get_runtime, set_runtime
from ..telegram.client import TelegramError, get_bot
from ..telegram.updates import handle_update
from .comments import _enrich
from .reports import report_out

router = APIRouter(tags=["admin"])


class RuntimeIn(BaseModel):
    ai_model_classify: str | None = Field(default=None, max_length=128)
    ai_model_report: str | None = Field(default=None, max_length=128)
    auto_classify: bool | None = None
    classify_interval_min: int | None = Field(default=None, ge=1, le=1440)
    report_hour: int | None = Field(default=None, ge=0, le=23)
    report_max_comments: int | None = Field(default=None, ge=50, le=10000)
    ai_global_context: str | None = Field(default=None, max_length=4000)
    report_notify_chat_id: str | None = Field(default=None, max_length=64)
    anonymize_authors: bool | None = None


@router.get("/settings")
async def get_settings_ep(admin: User = AdminUser, session: AsyncSession = Depends(get_session)):
    now = utcnow()
    return {
        "runtime": await get_runtime(session),
        "env": {
            "bot_configured": bool(settings.bot_token),
            "telegram_mode": settings.telegram_mode,
            "ai_configured": ai.ai_configured(),
            "public_url": settings.public_url,
            "timezone": settings.timezone,
            "database": "sqlite" if settings.db_url.startswith("sqlite") else "postgresql",
        },
        "ai_usage": {
            "day": await ai.usage_summary(session, now - dt.timedelta(days=1)),
            "month": await ai.usage_summary(session, now - dt.timedelta(days=30)),
        },
    }


@router.put("/settings")
async def put_settings(body: RuntimeIn, request: Request, admin: User = AdminUser,
                       session: AsyncSession = Depends(get_session)):
    patch = body.model_dump(exclude_none=True)
    data = await set_runtime(session, patch)
    audit(session, admin, "settings.updated", ip=client_ip(request), **patch)
    await session.commit()
    return data


@router.post("/settings/test-ai")
async def test_ai(admin: User = AdminUser, session: AsyncSession = Depends(get_session)):
    cfg = await get_runtime(session)
    out: dict[str, Any] = {}
    for key in ("ai_model_classify", "ai_model_report"):
        try:
            res, usage = await ai.chat_json(session, "test", cfg[key], "Отвечай только JSON.",
                                            'Верни {"ok": true, "lang": "ru"}', max_tokens=50)
            out[key] = {"ok": bool(res.get("ok")), "model": cfg[key], "cost_usd": usage["cost"]}
        except ai.AiError as e:
            out[key] = {"ok": False, "model": cfg[key], "error": str(e)}
    await session.commit()
    return out


@router.post("/settings/test-notify")
async def test_notify(admin: User = AdminUser, session: AsyncSession = Depends(get_session)):
    cfg = await get_runtime(session)
    chat = str(cfg.get("report_notify_chat_id") or "").strip()
    bot = get_bot()
    if not chat or not bot:
        raise HTTPException(400, "Не задан чат для уведомлений или BOT_TOKEN")
    try:
        await bot.call("sendMessage", {"chat_id": chat, "text": "✅ TG SMM: тестовое уведомление. Сюда будут приходить ежедневные сводки."})
    except TelegramError as e:
        raise HTTPException(400, f"{e.human}. Пользователь должен сначала написать боту /start.")
    return {"ok": True}


@router.get("/models")
async def list_models(admin: User = AdminUser):
    """Список моделей OpenRouter для выпадающего списка."""
    import httpx

    try:
        async with httpx.AsyncClient(timeout=20) as c:
            r = await c.get(f"{settings.openrouter_base_url}/models")
            data = r.json().get("data", [])
    except Exception as e:  # noqa: BLE001
        raise HTTPException(502, f"Не удалось получить список моделей: {e!r}")
    return [
        {"id": m["id"], "name": m.get("name"), "context": m.get("context_length"),
         "prompt_price": (m.get("pricing") or {}).get("prompt"),
         "completion_price": (m.get("pricing") or {}).get("completion")}
        for m in data if ":" not in m["id"] and not m["id"].startswith("~")
    ]


@router.get("/audit")
async def audit_log(action: str | None = None, user_id: int | None = None, limit: int = Query(100, le=500),
                    offset: int = 0, admin: User = AdminUser, session: AsyncSession = Depends(get_session)):
    q = select(AuditLog)
    if action:
        q = q.where(AuditLog.action.like(f"{action}%"))
    if user_id:
        q = q.where(AuditLog.user_id == user_id)
    total = (await session.execute(select(func.count()).select_from(q.subquery()))).scalar_one()
    rows = (await session.execute(q.order_by(AuditLog.id.desc()).limit(limit).offset(offset))).scalars().all()
    return {"total": total, "items": [
        {"id": r.id, "username": r.username, "action": r.action, "entity": r.entity, "entity_id": r.entity_id,
         "details": r.details, "ip": r.ip, "created_at": r.created_at} for r in rows]}


@router.get("/dashboard")
async def dashboard(channel_id: int | None = None, user: User = ActiveUser,
                    session: AsyncSession = Depends(get_session)):
    if channel_id:
        await check_channel(session, user, channel_id, "comments.read")
        allowed: list[int] | None = [channel_id]
    else:
        allowed = await allowed_channel_ids(session, user, "comments.read")
    since = utcnow() - dt.timedelta(days=1)
    week = utcnow() - dt.timedelta(days=7)

    def scope(q, col):
        return q.where(col.in_(allowed)) if allowed is not None else q

    uc = (Comment.is_ours.is_(False), Comment.status != "deleted")
    comments_24h = (await session.execute(scope(select(func.count(Comment.id)).where(*uc, Comment.date >= since), Comment.channel_id))).scalar_one()
    needs = scope(select(Comment).where(*uc, Comment.ai_needs_reply.is_(True), Comment.status.in_(["new", "read"])), Comment.channel_id)
    needs_count = (await session.execute(select(func.count()).select_from(needs.subquery()))).scalar_one()
    urgent = (await session.execute(needs.order_by(
        (Comment.ai_priority == "high").desc(), Comment.date.desc()).limit(10))).scalars().all()
    by_cat = dict((await session.execute(scope(
        select(Comment.ai_category, func.count()).where(*uc, Comment.date >= week).group_by(Comment.ai_category), Comment.channel_id))).all())
    by_sent = dict((await session.execute(scope(
        select(Comment.ai_sentiment, func.count()).where(*uc, Comment.date >= week).group_by(Comment.ai_sentiment), Comment.channel_id))).all())
    # динамика по дням за 14 дней
    days = utcnow() - dt.timedelta(days=14)
    daily_rows = (await session.execute(scope(select(Comment.date, Comment.ai_sentiment).where(*uc, Comment.date >= days), Comment.channel_id))).all()
    daily: dict[str, dict[str, int]] = {}
    for d, s in daily_rows:
        key = d.date().isoformat()
        daily.setdefault(key, {"total": 0, "negative": 0})
        daily[key]["total"] += 1
        if s == "negative":
            daily[key]["negative"] += 1
    posted_allowed = [channel_id] if channel_id else await allowed_channel_ids(session, user, "posts.read")
    pq = select(Post).where(Post.status == "scheduled")
    if posted_allowed is not None:
        pq = pq.where(Post.channel_id.in_(posted_allowed))
    scheduled = (await session.execute(pq.order_by(Post.scheduled_at).limit(5))).scalars().all()
    rq = select(AiReport).where(AiReport.status == "done")
    if allowed is not None:
        rq = rq.where(AiReport.channel_id.in_(allowed))
    reports = (await session.execute(rq.order_by(AiReport.created_at.desc()).limit(3))).scalars().all()
    from .posts import post_out

    return {
        "comments_24h": comments_24h,
        "needs_reply": needs_count,
        "urgent": await _enrich(session, list(urgent)),
        "by_category_7d": {k or "unclassified": v for k, v in by_cat.items()},
        "by_sentiment_7d": {k or "unknown": v for k, v in by_sent.items()},
        "daily": [{"date": k, **v} for k, v in sorted(daily.items())],
        "scheduled": [await post_out(session, p) for p in scheduled],
        "reports": [await report_out(session, r) for r in reports],
        "categories": ai.CATEGORIES,
        "ai_configured": ai.ai_configured(),
    }


@router.post("/telegram/webhook", include_in_schema=False)
async def telegram_webhook(request: Request, bg: BackgroundTasks,
                           x_telegram_bot_api_secret_token: str | None = Header(default=None)):
    if settings.telegram_mode != "webhook" or x_telegram_bot_api_secret_token != settings.webhook_secret:
        raise HTTPException(403, "forbidden")
    update = await request.json()
    bg.add_task(handle_update, update)
    return {"ok": True}
