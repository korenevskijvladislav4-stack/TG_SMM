"""Фоновые задачи: отложенные публикации, авто-классификация, ежедневные отчёты."""
from __future__ import annotations

import asyncio
import datetime as dt
import logging
import time
from zoneinfo import ZoneInfo

from sqlalchemy import select, update

from ..config import settings
from ..db import SessionLocal
from ..models import AiReport, Channel, Post, utcnow
from ..telegram.client import TelegramError, get_bot
from . import ai
from .audit import audit
from .publisher import PostValidationError, publish_by_id
from .runtime import get_runtime

log = logging.getLogger("scheduler")

TICK = 15  # секунд
_last_classify = 0.0


async def recover_stuck() -> None:
    """После рестарта посты в статусе publishing могли быть отправлены — не переотправляем автоматически."""
    async with SessionLocal() as s:
        await s.execute(
            update(Post).where(Post.status == "publishing").values(
                status="failed",
                error="Публикация прервана перезапуском сервера. Проверьте канал, прежде чем публиковать повторно.",
            )
        )
        await s.execute(update(AiReport).where(AiReport.status.in_(["pending", "running"])).values(
            status="failed", error="Прервано перезапуском сервера"))
        await s.commit()


async def publish_due() -> None:
    bot = get_bot()
    if not bot:
        return
    async with SessionLocal() as s:
        ids = (await s.execute(
            select(Post.id).where(Post.status == "scheduled", Post.scheduled_at <= utcnow()).order_by(Post.scheduled_at).limit(20)
        )).scalars().all()
    for pid in ids:
        async with SessionLocal() as s:
            try:
                await publish_by_id(s, bot, pid)
                audit(s, None, "post.published_scheduled", "post", pid)
                await s.commit()
            except (TelegramError, PostValidationError) as e:
                log.warning("Scheduled post %s failed: %s", pid, e)
            except Exception:
                log.exception("Scheduled post %s crashed", pid)


async def auto_classify() -> None:
    global _last_classify
    if not ai.ai_configured():
        return
    async with SessionLocal() as s:
        cfg = await get_runtime(s)
    if not cfg["auto_classify"]:
        return
    if time.monotonic() - _last_classify < max(1, int(cfg["classify_interval_min"])) * 60:
        return
    _last_classify = time.monotonic()
    try:
        n = await ai.classify_pending(limit=300)
        if n:
            log.info("Classified %s comments", n)
    except ai.AiError as e:
        log.warning("Auto classify failed: %s", e)


async def daily_reports() -> None:
    if not ai.ai_configured():
        return
    tz = ZoneInfo(settings.timezone)
    now_local = dt.datetime.now(tz)
    async with SessionLocal() as s:
        cfg = await get_runtime(s)
        if now_local.hour != int(cfg["report_hour"]):
            return
        day_start = now_local.replace(hour=0, minute=0, second=0, microsecond=0).astimezone(dt.timezone.utc)
        channels = (await s.execute(
            select(Channel).where(Channel.status == "active", Channel.auto_report_daily.is_(True)))).scalars().all()
        to_run = []
        for ch in channels:
            exists = (await s.execute(select(AiReport.id).where(
                AiReport.channel_id == ch.id, AiReport.is_auto.is_(True), AiReport.created_at >= day_start).limit(1)
            )).scalar_one_or_none()
            if exists:
                continue
            now = utcnow()
            r = AiReport(channel_id=ch.id, period_from=now - dt.timedelta(days=1), period_to=now, is_auto=True)
            s.add(r)
            await s.flush()
            to_run.append((r.id, ch.id))
        await s.commit()
        notify = str(cfg.get("report_notify_chat_id") or "").strip()
    for rid, ch_id in to_run:
        await ai.run_report(rid)
        if notify:
            await _send_digest(rid, ch_id, notify)


async def _send_digest(report_id: int, channel_id: int, chat_id: str) -> None:
    bot = get_bot()
    if not bot:
        return
    async with SessionLocal() as s:
        r = await s.get(AiReport, report_id)
        ch = await s.get(Channel, channel_id)
        if not r or r.status != "done":
            return
        try:
            await bot.call("sendMessage", {"chat_id": chat_id, "text": ai.report_digest_text(r, ch),
                                           "parse_mode": "HTML", "link_preview_options": {"is_disabled": True}})
        except TelegramError as e:
            log.warning("Digest delivery failed: %s", e)


async def run_scheduler(stop: asyncio.Event) -> None:
    await recover_stuck()
    while not stop.is_set():
        for job in (publish_due, auto_classify, daily_reports):
            try:
                await job()
            except Exception:
                log.exception("Job %s failed", job.__name__)
        try:
            await asyncio.wait_for(stop.wait(), timeout=TICK)
        except asyncio.TimeoutError:
            pass
