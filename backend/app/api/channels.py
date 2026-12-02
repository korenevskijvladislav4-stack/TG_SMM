from __future__ import annotations

import datetime as dt
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field
from sqlalchemy import case, delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from ..config import settings
from ..db import get_session
from ..deps import ActiveUser, AdminUser, channel_roles_map, check_channel, client_ip
from ..models import Channel, ChannelAccess, Comment, Post, User, utcnow
from ..services.audit import audit
from ..services.channels import ChannelRefError, apply_info, inspect_channel, parse_channel_ref, readiness
from ..telegram.client import TelegramError, get_bot, require_bot
from ..telegram.runner import state as tg_state

router = APIRouter(tags=["channels"])


class ChannelAdd(BaseModel):
    ref: str = Field(min_length=2, max_length=256)


class ChannelPatch(BaseModel):
    ai_context: str | None = Field(default=None, max_length=4000)
    auto_report_daily: bool | None = None


class MemberSet(BaseModel):
    role: Literal["editor", "moderator", "viewer"] | None


async def _bot_can_read_all() -> bool:
    bot = get_bot()
    if not bot:
        return False
    try:
        return bool((await bot.get_me()).get("can_read_all_group_messages"))
    except TelegramError:
        return False


async def _stats(session: AsyncSession, ids: list[int]) -> dict[int, dict]:
    if not ids:
        return {}
    since = utcnow() - dt.timedelta(hours=24)
    out = {i: {"posts": 0, "scheduled": 0, "comments_24h": 0, "new_comments": 0, "needs_reply": 0, "negative_24h": 0}
           for i in ids}
    for r in (await session.execute(
        select(Post.channel_id, func.count(Post.id),
               func.sum(case((Post.status == "scheduled", 1), else_=0)))
        .where(Post.channel_id.in_(ids), Post.status != "deleted").group_by(Post.channel_id)
    )).all():
        out[r[0]]["posts"] = r[1]
        out[r[0]]["scheduled"] = int(r[2] or 0)
    user_c = (Comment.channel_id.in_(ids), Comment.is_ours.is_(False), Comment.status != "deleted")
    for r in (await session.execute(
        select(Comment.channel_id,
               func.sum(case((Comment.date >= since, 1), else_=0)),
               func.sum(case((Comment.status == "new", 1), else_=0)),
               func.sum(case(((Comment.ai_needs_reply.is_(True)) & (Comment.status.in_(["new", "read"])), 1), else_=0)),
               func.sum(case(((Comment.date >= since) & (Comment.ai_sentiment == "negative"), 1), else_=0)))
        .where(*user_c).group_by(Comment.channel_id)
    )).all():
        out[r[0]].update(comments_24h=int(r[1] or 0), new_comments=int(r[2] or 0),
                         needs_reply=int(r[3] or 0), negative_24h=int(r[4] or 0))
    return out


def _channel_out(ch: Channel, role: str | None, can_read_all: bool, stats: dict | None = None) -> dict:
    return {
        "id": ch.id, "tg_chat_id": ch.tg_chat_id, "title": ch.title, "username": ch.username, "status": ch.status,
        "my_role": role,
        "bot_is_admin": ch.bot_is_admin, "can_post": ch.can_post, "can_edit": ch.can_edit, "can_delete": ch.can_delete,
        "discussion_chat_id": ch.discussion_chat_id, "discussion_title": ch.discussion_title,
        "bot_in_discussion": ch.bot_in_discussion, "bot_admin_in_discussion": ch.bot_admin_in_discussion,
        "can_delete_comments": ch.can_delete_comments, "can_ban_users": ch.can_ban_users,
        "ai_context": ch.ai_context, "auto_report_daily": ch.auto_report_daily,
        "last_checked_at": ch.last_checked_at, "last_error": ch.last_error, "created_at": ch.created_at,
        "readiness": readiness(ch, can_read_all),
        "stats": stats,
    }


# ------------------------------------------------------------------ бот
@router.get("/bot")
async def bot_info(user: User = ActiveUser):
    bot = get_bot()
    if not bot:
        return {"configured": False, "mode": settings.telegram_mode}
    try:
        me = await bot.get_me()
    except TelegramError as e:
        return {"configured": True, "ok": False, "error": e.human, "mode": settings.telegram_mode}
    return {
        "configured": True, "ok": True, "id": me["id"], "username": me.get("username"), "name": me.get("first_name"),
        "can_read_all_group_messages": me.get("can_read_all_group_messages", False),
        "mode": settings.telegram_mode, "running": tg_state["running"], "last_error": tg_state["last_error"],
        "last_update_at": tg_state["last_update_at"],
        "add_to_channel_url": f"https://t.me/{me.get('username')}?startchannel&admin=post_messages+edit_messages+delete_messages",
        "add_to_group_url": f"https://t.me/{me.get('username')}?startgroup=true&admin=delete_messages+restrict_members",
    }


# ------------------------------------------------------------------ каналы
@router.get("/channels")
async def list_channels(user: User = ActiveUser, session: AsyncSession = Depends(get_session)):
    roles = await channel_roles_map(session, user)
    if not roles:
        return []
    chans = (await session.execute(
        select(Channel).where(Channel.id.in_(roles.keys()), Channel.status != "pending").order_by(Channel.title)
    )).scalars().all()
    stats = await _stats(session, [c.id for c in chans])
    cra = await _bot_can_read_all()
    return [_channel_out(c, roles[c.id], cra, stats.get(c.id)) for c in chans]


@router.get("/channels/discovered")
async def discovered(admin: User = AdminUser, session: AsyncSession = Depends(get_session)):
    chans = (await session.execute(select(Channel).where(Channel.status == "pending").order_by(Channel.created_at.desc()))).scalars().all()
    cra = await _bot_can_read_all()
    return [_channel_out(c, "admin", cra) for c in chans]


@router.post("/channels")
async def add_channel(body: ChannelAdd, request: Request, admin: User = AdminUser,
                      session: AsyncSession = Depends(get_session)):
    try:
        ref = parse_channel_ref(body.ref)
        info = await inspect_channel(require_bot(), ref)
    except ChannelRefError as e:
        raise HTTPException(400, str(e))
    except TelegramError as e:
        raise HTTPException(400, e.human + ". Убедитесь, что бот добавлен в канал администратором.")
    ch = (await session.execute(select(Channel).where(Channel.tg_chat_id == info["tg_chat_id"]))).scalar_one_or_none()
    if ch and ch.status == "active":
        raise HTTPException(409, "Канал уже подключён")
    if not ch:
        ch = Channel(tg_chat_id=info["tg_chat_id"], added_by=admin.id)
        session.add(ch)
    apply_info(ch, info)
    ch.status = "active"
    await session.flush()
    audit(session, admin, "channel.added", "channel", ch.id, ip=client_ip(request), title=ch.title)
    await session.commit()
    return _channel_out(ch, "admin", await _bot_can_read_all())


@router.post("/channels/{channel_id}/confirm")
async def confirm_channel(channel_id: int, request: Request, admin: User = AdminUser,
                          session: AsyncSession = Depends(get_session)):
    ch = await session.get(Channel, channel_id)
    if not ch:
        raise HTTPException(404, "Канал не найден")
    try:
        apply_info(ch, await inspect_channel(require_bot(), ch.tg_chat_id))
    except TelegramError as e:
        raise HTTPException(400, e.human)
    ch.status = "active"
    ch.added_by = ch.added_by or admin.id
    audit(session, admin, "channel.added", "channel", ch.id, ip=client_ip(request), title=ch.title)
    await session.commit()
    return _channel_out(ch, "admin", await _bot_can_read_all())


@router.get("/channels/{channel_id}")
async def get_channel(channel_id: int, user: User = ActiveUser, session: AsyncSession = Depends(get_session)):
    ch = await check_channel(session, user, channel_id, "posts.read")
    roles = await channel_roles_map(session, user)
    stats = await _stats(session, [ch.id])
    return _channel_out(ch, roles.get(ch.id), await _bot_can_read_all(), stats.get(ch.id))


@router.post("/channels/{channel_id}/check")
async def recheck_channel(channel_id: int, user: User = ActiveUser, session: AsyncSession = Depends(get_session)):
    ch = await check_channel(session, user, channel_id, "posts.read")
    try:
        bot = require_bot()
        await bot.get_me(force=True)
        apply_info(ch, await inspect_channel(bot, ch.tg_chat_id))
        if ch.status == "disconnected" and ch.bot_is_admin:
            ch.status = "active"
    except TelegramError as e:
        ch.last_error = e.human
        ch.last_checked_at = utcnow()
        if "not found" in e.description.lower() or "kicked" in e.description.lower():
            ch.bot_is_admin = ch.can_post = False
            if ch.status == "active":
                ch.status = "disconnected"
    await session.commit()
    roles = await channel_roles_map(session, user)
    return _channel_out(ch, roles.get(ch.id), await _bot_can_read_all(), (await _stats(session, [ch.id])).get(ch.id))


@router.patch("/channels/{channel_id}")
async def patch_channel(channel_id: int, body: ChannelPatch, request: Request, admin: User = AdminUser,
                        session: AsyncSession = Depends(get_session)):
    ch = await session.get(Channel, channel_id)
    if not ch:
        raise HTTPException(404, "Канал не найден")
    changes = body.model_dump(exclude_none=True)
    for k, v in changes.items():
        setattr(ch, k, v)
    audit(session, admin, "channel.updated", "channel", ch.id, ip=client_ip(request), **changes)
    await session.commit()
    return _channel_out(ch, "admin", await _bot_can_read_all())


@router.delete("/channels/{channel_id}")
async def delete_channel(channel_id: int, request: Request, leave: bool = False, admin: User = AdminUser,
                         session: AsyncSession = Depends(get_session)):
    """Удаляет канал из приложения вместе с постами/комментариями/отчётами. leave=true — бот выйдет из канала."""
    ch = await session.get(Channel, channel_id)
    if not ch:
        raise HTTPException(404, "Канал не найден")
    if leave and (bot := get_bot()):
        for cid in filter(None, (ch.tg_chat_id, ch.discussion_chat_id)):
            try:
                await bot.call("leaveChat", {"chat_id": cid})
            except TelegramError:
                pass
    audit(session, admin, "channel.deleted", "channel", ch.id, ip=client_ip(request), title=ch.title, leave=leave)
    await session.delete(ch)
    await session.commit()
    return {"ok": True}


# ------------------------------------------------------------------ доступ к каналу
@router.get("/channels/{channel_id}/members")
async def channel_members(channel_id: int, admin: User = AdminUser, session: AsyncSession = Depends(get_session)):
    if not await session.get(Channel, channel_id):
        raise HTTPException(404, "Канал не найден")
    users = (await session.execute(select(User).order_by(User.username))).scalars().all()
    acc = {a.user_id: a.role for a in (await session.execute(
        select(ChannelAccess).where(ChannelAccess.channel_id == channel_id))).scalars()}
    return [{"user_id": u.id, "username": u.username, "display_name": u.display_name, "is_active": u.is_active,
             "global_role": u.role, "role": "admin" if u.role == "admin" else acc.get(u.id)} for u in users]


@router.put("/channels/{channel_id}/members/{user_id}")
async def set_member(channel_id: int, user_id: int, body: MemberSet, request: Request, admin: User = AdminUser,
                     session: AsyncSession = Depends(get_session)):
    if not await session.get(Channel, channel_id):
        raise HTTPException(404, "Канал не найден")
    u = await session.get(User, user_id)
    if not u:
        raise HTTPException(404, "Пользователь не найден")
    if u.role == "admin":
        raise HTTPException(400, "Администратор и так имеет доступ ко всем каналам")
    await session.execute(delete(ChannelAccess).where(ChannelAccess.user_id == user_id, ChannelAccess.channel_id == channel_id))
    if body.role:
        session.add(ChannelAccess(user_id=user_id, channel_id=channel_id, role=body.role, granted_by=admin.id))
    audit(session, admin, "channel.access_changed", "channel", channel_id, ip=client_ip(request),
          target_user=u.username, role=body.role)
    await session.commit()
    return {"ok": True}
