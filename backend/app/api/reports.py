from __future__ import annotations

import datetime as dt

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, Request
from pydantic import BaseModel
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from ..db import get_session
from ..deps import ActiveUser, allowed_channel_ids, check_channel, client_ip
from ..models import AiReport, Channel, Post, User, utcnow
from ..services import ai
from ..services.audit import audit
from ..telegram.formatting import html_to_plain

router = APIRouter(prefix="/reports", tags=["reports"])


class ReportIn(BaseModel):
    channel_id: int
    post_id: int | None = None
    period_from: dt.datetime | None = None
    period_to: dt.datetime | None = None


async def report_out(session: AsyncSession, r: AiReport, full: bool = False) -> dict:
    ch = await session.get(Channel, r.channel_id)
    post_title = None
    if r.post_id:
        p = await session.get(Post, r.post_id)
        post_title = html_to_plain(p.text)[:120] if p else None
    author = await session.get(User, r.created_by) if r.created_by else None
    out = {
        "id": r.id, "channel_id": r.channel_id, "channel_title": ch.title if ch else "", "post_id": r.post_id,
        "post_title": post_title, "period_from": r.period_from, "period_to": r.period_to, "status": r.status,
        "is_auto": r.is_auto, "model": r.model, "comments_count": r.comments_count, "error": r.error,
        "prompt_tokens": r.prompt_tokens, "completion_tokens": r.completion_tokens, "cost_usd": r.cost_usd,
        "created_by": author.username if author else ("авто" if r.is_auto else None),
        "created_at": r.created_at, "finished_at": r.finished_at,
        "summary": ((r.result or {}).get("ai") or {}).get("summary", "")[:300],
    }
    if full:
        out["result"] = r.result
        out["categories"] = ai.CATEGORIES
    return out


@router.get("")
async def list_reports(channel_id: int | None = None, limit: int = Query(30, le=100), offset: int = 0,
                       user: User = ActiveUser, session: AsyncSession = Depends(get_session)):
    q = select(AiReport)
    if channel_id:
        await check_channel(session, user, channel_id, "reports.read")
        q = q.where(AiReport.channel_id == channel_id)
    else:
        allowed = await allowed_channel_ids(session, user, "reports.read")
        if allowed is not None:
            q = q.where(AiReport.channel_id.in_(allowed))
    total = (await session.execute(select(func.count()).select_from(q.subquery()))).scalar_one()
    rows = (await session.execute(q.order_by(AiReport.created_at.desc()).limit(limit).offset(offset))).scalars().all()
    return {"total": total, "items": [await report_out(session, r) for r in rows]}


@router.post("")
async def create_report(body: ReportIn, bg: BackgroundTasks, request: Request, user: User = ActiveUser,
                        session: AsyncSession = Depends(get_session)):
    ch = await check_channel(session, user, body.channel_id, "reports.create")
    if not ai.ai_configured():
        raise HTTPException(400, "ИИ не настроен: задайте OPENROUTER_API_KEY в .env")
    if body.post_id:
        p = await session.get(Post, body.post_id)
        if not p or p.channel_id != ch.id:
            raise HTTPException(400, "Пост не принадлежит каналу")
    now = utcnow()
    pf = body.period_from or (now - dt.timedelta(days=7 if not body.post_id else 3650))
    pt = body.period_to or now
    if pf >= pt:
        raise HTTPException(400, "Начало периода должно быть раньше конца")
    running = (await session.execute(select(func.count(AiReport.id)).where(
        AiReport.channel_id == ch.id, AiReport.status.in_(["pending", "running"])))).scalar_one()
    if running >= 2:
        raise HTTPException(429, "По этому каналу уже формируются отчёты — дождитесь завершения")
    r = AiReport(channel_id=ch.id, post_id=body.post_id, period_from=pf, period_to=pt, created_by=user.id)
    session.add(r)
    await session.flush()
    audit(session, user, "report.created", "report", r.id, ip=client_ip(request), channel=ch.title)
    await session.commit()
    bg.add_task(ai.run_report, r.id)
    return await report_out(session, r)


@router.get("/{report_id}")
async def get_report(report_id: int, user: User = ActiveUser, session: AsyncSession = Depends(get_session)):
    r = await session.get(AiReport, report_id)
    if not r:
        raise HTTPException(404, "Отчёт не найден")
    await check_channel(session, user, r.channel_id, "reports.read")
    return await report_out(session, r, full=True)


@router.delete("/{report_id}")
async def delete_report(report_id: int, user: User = ActiveUser, session: AsyncSession = Depends(get_session)):
    r = await session.get(AiReport, report_id)
    if not r:
        raise HTTPException(404, "Отчёт не найден")
    await check_channel(session, user, r.channel_id, "reports.create")
    await session.delete(r)
    await session.commit()
    return {"ok": True}
