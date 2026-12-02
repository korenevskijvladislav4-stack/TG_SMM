from __future__ import annotations

import datetime as dt
from typing import Literal

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field
from sqlalchemy import func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from ..db import get_session
from ..deps import ActiveUser, allowed_channel_ids, check_channel, client_ip
from ..models import Channel, Comment, Post, User, utcnow
from ..services import ai
from ..services.audit import audit
from ..telegram.client import TelegramError, require_bot
from ..telegram.formatting import html_to_plain

router = APIRouter(prefix="/comments", tags=["comments"])

Status = Literal["new", "read", "answered", "ignored"]


class StatusIn(BaseModel):
    status: Status


class BulkStatusIn(BaseModel):
    ids: list[int] = Field(max_length=500)
    status: Status


class ReplyIn(BaseModel):
    text: str = Field(min_length=1, max_length=4096)


class BanIn(BaseModel):
    delete_messages: bool = True


class ClassifyIn(BaseModel):
    channel_id: int | None = None
    ids: list[int] | None = None
    reclassify: bool = False


def comment_out(c: Comment, post_snippet: str | None = None, answered_by: str | None = None) -> dict:
    return {
        "id": c.id, "channel_id": c.channel_id, "post_id": c.post_id, "post_snippet": post_snippet,
        "message_id": c.message_id, "chat_id": c.chat_id, "thread_id": c.thread_id,
        "reply_to_message_id": c.reply_to_message_id,
        "author_id": c.author_id, "author_name": c.author_name, "author_username": c.author_username,
        "is_ours": c.is_ours, "text": c.text, "media_type": c.media_type, "date": c.date, "edited_at": c.edited_at,
        "status": c.status, "answered_by": answered_by,
        "ai": None if c.ai_processed_at is None else {
            "category": c.ai_category, "sentiment": c.ai_sentiment, "toxic": c.ai_toxic,
            "needs_reply": c.ai_needs_reply, "priority": c.ai_priority, "summary": c.ai_summary,
        },
        "link": _tg_link(c),
    }


def _tg_link(c: Comment) -> str | None:
    cid = str(c.chat_id)
    if cid.startswith("-100"):
        base = f"https://t.me/c/{cid[4:]}/{c.message_id}"
        return base + (f"?thread={c.thread_id}" if c.thread_id else "")
    return None


async def _enrich(session: AsyncSession, comments: list[Comment]) -> list[dict]:
    pids = {c.post_id for c in comments if c.post_id}
    snippets = {}
    if pids:
        snippets = {r.id: html_to_plain(r.text)[:140] for r in
                    (await session.execute(select(Post.id, Post.text).where(Post.id.in_(pids)))).all()}
    uids = {c.answered_by for c in comments if c.answered_by}
    names = {}
    if uids:
        names = dict((await session.execute(select(User.id, User.username).where(User.id.in_(uids)))).all())
    return [comment_out(c, snippets.get(c.post_id), names.get(c.answered_by)) for c in comments]


def _filters(query, *, channel_ids, post_id, category, sentiment, status, needs_reply, priority, toxic, q,
             date_from, date_to, include_ours, author_id):
    if channel_ids is not None:
        query = query.where(Comment.channel_id.in_(channel_ids))
    if post_id:
        query = query.where(Comment.post_id == post_id)
    if category:
        cats = category.split(",")
        if "unclassified" in cats:
            query = query.where(or_(Comment.ai_category.in_(cats), Comment.ai_processed_at.is_(None)))
        else:
            query = query.where(Comment.ai_category.in_(cats))
    if sentiment:
        query = query.where(Comment.ai_sentiment.in_(sentiment.split(",")))
    if status:
        query = query.where(Comment.status.in_(status.split(",")))
    else:
        query = query.where(Comment.status != "deleted")
    if needs_reply:
        query = query.where(Comment.ai_needs_reply.is_(True), Comment.status.in_(["new", "read"]))
    if priority:
        query = query.where(Comment.ai_priority.in_(priority.split(",")))
    if toxic:
        query = query.where(Comment.ai_toxic.is_(True))
    if q:
        like = f"%{q}%"
        query = query.where(or_(Comment.text.ilike(like), Comment.author_name.ilike(like),
                                Comment.author_username.ilike(like), Comment.ai_summary.ilike(like)))
    if date_from:
        query = query.where(Comment.date >= date_from)
    if date_to:
        query = query.where(Comment.date <= date_to)
    if not include_ours:
        query = query.where(Comment.is_ours.is_(False))
    if author_id:
        query = query.where(Comment.author_id == author_id)
    return query


@router.get("")
async def list_comments(
    channel_id: int | None = None, post_id: int | None = None, category: str | None = None,
    sentiment: str | None = None, status: str | None = None, needs_reply: bool = False,
    priority: str | None = None, toxic: bool = False, q: str | None = None,
    date_from: dt.datetime | None = None, date_to: dt.datetime | None = None,
    include_ours: bool = False, author_id: int | None = None, ids: str | None = None,
    limit: int = Query(50, le=200), offset: int = 0,
    user: User = ActiveUser, session: AsyncSession = Depends(get_session),
):
    if ids:
        id_list = [int(x) for x in ids.split(",") if x.strip().isdigit()][:200]
        allowed = await allowed_channel_ids(session, user, "comments.read")
        q = select(Comment).where(Comment.id.in_(id_list))
        if allowed is not None:
            q = q.where(Comment.channel_id.in_(allowed))
        rows = (await session.execute(q.order_by(Comment.date))).scalars().all()
        return {"total": len(rows), "items": await _enrich(session, list(rows))}
    if channel_id:
        await check_channel(session, user, channel_id, "comments.read")
        ids = [channel_id]
    else:
        ids = await allowed_channel_ids(session, user, "comments.read")
    query = _filters(select(Comment), channel_ids=ids, post_id=post_id, category=category, sentiment=sentiment,
                     status=status, needs_reply=needs_reply, priority=priority, toxic=toxic, q=q,
                     date_from=date_from, date_to=date_to, include_ours=include_ours, author_id=author_id)
    total = (await session.execute(select(func.count()).select_from(query.subquery()))).scalar_one()
    rows = (await session.execute(query.order_by(Comment.date.desc()).limit(limit).offset(offset))).scalars().all()
    return {"total": total, "items": await _enrich(session, list(rows))}


@router.get("/stats")
async def comment_stats(
    channel_id: int | None = None, post_id: int | None = None,
    date_from: dt.datetime | None = None, date_to: dt.datetime | None = None,
    user: User = ActiveUser, session: AsyncSession = Depends(get_session),
):
    if channel_id:
        await check_channel(session, user, channel_id, "comments.read")
        ids = [channel_id]
    else:
        ids = await allowed_channel_ids(session, user, "comments.read")
    base = _filters(select(Comment), channel_ids=ids, post_id=post_id, category=None, sentiment=None, status=None,
                    needs_reply=False, priority=None, toxic=False, q=None, date_from=date_from, date_to=date_to,
                    include_ours=False, author_id=None).subquery()

    async def group(col):
        return {k or "unclassified": v for k, v in (await session.execute(
            select(col, func.count()).select_from(base).group_by(col))).all()}

    return {
        "by_category": await group(base.c.ai_category),
        "by_sentiment": await group(base.c.ai_sentiment),
        "by_status": await group(base.c.status),
        "total": (await session.execute(select(func.count()).select_from(base))).scalar_one(),
        "needs_reply": (await session.execute(select(func.count()).select_from(base).where(
            base.c.ai_needs_reply.is_(True), base.c.status.in_(["new", "read"])))).scalar_one(),
        "unclassified": (await session.execute(select(func.count()).select_from(base).where(
            base.c.ai_processed_at.is_(None)))).scalar_one(),
        "categories": ai.CATEGORIES,
    }


@router.get("/{comment_id}/thread")
async def thread(comment_id: int, user: User = ActiveUser, session: AsyncSession = Depends(get_session)):
    """Комментарий с контекстом: на что отвечает и ответы на него."""
    c = await session.get(Comment, comment_id)
    if not c:
        raise HTTPException(404, "Комментарий не найден")
    await check_channel(session, user, c.channel_id, "comments.read")
    related = select(Comment).where(Comment.chat_id == c.chat_id, or_(
        Comment.reply_to_message_id == c.message_id,
        Comment.message_id == (c.reply_to_message_id or -1)))
    rows = (await session.execute(related.order_by(Comment.date))).scalars().all()
    return {"comment": (await _enrich(session, [c]))[0], "related": await _enrich(session, list(rows))}


async def _get_mod(session: AsyncSession, user: User, comment_id: int) -> tuple[Comment, Channel]:
    c = await session.get(Comment, comment_id)
    if not c:
        raise HTTPException(404, "Комментарий не найден")
    ch = await check_channel(session, user, c.channel_id, "comments.moderate")
    return c, ch


@router.patch("/{comment_id}")
async def set_status(comment_id: int, body: StatusIn, user: User = ActiveUser,
                     session: AsyncSession = Depends(get_session)):
    c, _ = await _get_mod(session, user, comment_id)
    c.status = body.status
    if body.status == "answered":
        c.answered_by = user.id
    await session.commit()
    return (await _enrich(session, [c]))[0]


@router.post("/bulk-status")
async def bulk_status(body: BulkStatusIn, user: User = ActiveUser, session: AsyncSession = Depends(get_session)):
    allowed = await allowed_channel_ids(session, user, "comments.moderate")
    q = update(Comment).where(Comment.id.in_(body.ids), Comment.status != "deleted").values(status=body.status)
    if allowed is not None:
        q = q.where(Comment.channel_id.in_(allowed))
    res = await session.execute(q)
    await session.commit()
    return {"updated": res.rowcount}


@router.post("/mark-all-read")
async def mark_all_read(channel_id: int | None = None, user: User = ActiveUser,
                        session: AsyncSession = Depends(get_session)):
    allowed = await allowed_channel_ids(session, user, "comments.moderate")
    q = update(Comment).where(Comment.status == "new")
    if channel_id:
        await check_channel(session, user, channel_id, "comments.moderate")
        q = q.where(Comment.channel_id == channel_id)
    elif allowed is not None:
        q = q.where(Comment.channel_id.in_(allowed))
    res = await session.execute(q.values(status="read"))
    await session.commit()
    return {"updated": res.rowcount}


class ThreadMessageIn(BaseModel):
    post_id: int
    text: str = Field(min_length=1, max_length=4096)


@router.post("/thread")
async def write_to_thread(body: ThreadMessageIn, request: Request, user: User = ActiveUser,
                          session: AsyncSession = Depends(get_session)):
    """Сообщение в ветку комментариев поста (не ответ на конкретный комментарий)."""
    post = await session.get(Post, body.post_id)
    if not post:
        raise HTTPException(404, "Пост не найден")
    ch = await check_channel(session, user, post.channel_id, "comments.moderate")
    if not ch.discussion_chat_id:
        raise HTTPException(400, "У канала нет группы обсуждения")
    if not post.discussion_message_id:
        raise HTTPException(400, "Ветка обсуждения этого поста боту пока неизвестна: она определится после первого "
                                 "комментария под постом (или публикуйте посты, когда бот уже в группе обсуждения)")
    try:
        msg = await require_bot().call("sendMessage", {
            "chat_id": ch.discussion_chat_id, "text": body.text,
            "reply_parameters": {"message_id": post.discussion_message_id, "allow_sending_without_reply": False},
            "link_preview_options": {"is_disabled": True},
        })
    except TelegramError as e:
        raise HTTPException(502, f"Telegram: {e.human}")
    me = await require_bot().get_me()
    c = Comment(
        channel_id=ch.id, post_id=post.id, chat_id=ch.discussion_chat_id, message_id=msg["message_id"],
        thread_id=post.discussion_message_id, author_id=me["id"],
        author_name=f"{me.get('first_name', 'Бот')} ({user.username})", author_username=me.get("username"),
        is_ours=True, text=body.text, date=utcnow(), status="read", answered_by=user.id,
    )
    session.add(c)
    audit(session, user, "comment.thread_message", "post", post.id, ip=client_ip(request), channel=ch.title)
    await session.commit()
    return (await _enrich(session, [c]))[0]


class SuggestIn(BaseModel):
    tone: str = Field(default="", max_length=200)


@router.post("/{comment_id}/suggest-reply")
async def suggest_reply(comment_id: int, body: SuggestIn, user: User = ActiveUser,
                        session: AsyncSession = Depends(get_session)):
    from ..services.ai_assist import suggest_replies

    c, ch = await _get_mod(session, user, comment_id)
    try:
        return await suggest_replies(session, ch, c, body.tone)
    except ai.AiError as e:
        raise HTTPException(502, str(e))


@router.post("/{comment_id}/reply")
async def reply(comment_id: int, body: ReplyIn, request: Request, user: User = ActiveUser,
                session: AsyncSession = Depends(get_session)):
    c, ch = await _get_mod(session, user, comment_id)
    try:
        msg = await require_bot().call("sendMessage", {
            "chat_id": c.chat_id, "text": body.text,
            "reply_parameters": {"message_id": c.message_id, "allow_sending_without_reply": True},
            "link_preview_options": {"is_disabled": True},
        })
    except TelegramError as e:
        raise HTTPException(502, f"Telegram: {e.human}")
    me = await require_bot().get_me()
    session.add(Comment(
        channel_id=c.channel_id, post_id=c.post_id, chat_id=c.chat_id, message_id=msg["message_id"],
        thread_id=c.thread_id, reply_to_message_id=c.message_id, author_id=me["id"],
        author_name=f"{me.get('first_name', 'Бот')} ({user.username})", author_username=me.get("username"),
        is_ours=True, text=body.text, date=utcnow(), status="read", answered_by=user.id,
    ))
    c.status = "answered"
    c.answered_by = user.id
    audit(session, user, "comment.replied", "comment", c.id, ip=client_ip(request), channel=ch.title)
    await session.commit()
    return (await _enrich(session, [c]))[0]


@router.post("/{comment_id}/delete")
async def delete_comment(comment_id: int, request: Request, user: User = ActiveUser,
                         session: AsyncSession = Depends(get_session)):
    c, ch = await _get_mod(session, user, comment_id)
    try:
        await require_bot().call("deleteMessage", {"chat_id": c.chat_id, "message_id": c.message_id})
    except TelegramError as e:
        if "not found" not in e.description.lower():
            raise HTTPException(502, f"Telegram: {e.human}")
    c.status = "deleted"
    audit(session, user, "comment.deleted", "comment", c.id, ip=client_ip(request), channel=ch.title,
          author=c.author_username or c.author_name, text=c.text[:300])
    await session.commit()
    return {"ok": True}


@router.post("/{comment_id}/ban")
async def ban_author(comment_id: int, body: BanIn, request: Request, user: User = ActiveUser,
                     session: AsyncSession = Depends(get_session)):
    c, ch = await _get_mod(session, user, comment_id)
    if not c.author_id or c.is_ours:
        raise HTTPException(400, "Автора нельзя заблокировать")
    bot = require_bot()
    try:
        if c.author_id < 0:  # пишет от имени канала
            await bot.call("banChatSenderChat", {"chat_id": c.chat_id, "sender_chat_id": c.author_id})
        else:
            await bot.call("banChatMember", {"chat_id": c.chat_id, "user_id": c.author_id,
                                             "revoke_messages": body.delete_messages})
    except TelegramError as e:
        raise HTTPException(502, f"Telegram: {e.human}")
    if body.delete_messages:
        await session.execute(update(Comment).where(Comment.chat_id == c.chat_id, Comment.author_id == c.author_id)
                              .values(status="deleted"))
    audit(session, user, "comment.author_banned", "comment", c.id, ip=client_ip(request), channel=ch.title,
          author=c.author_username or c.author_name, author_id=c.author_id)
    await session.commit()
    return {"ok": True}


@router.post("/classify")
async def classify(body: ClassifyIn, bg: BackgroundTasks, user: User = ActiveUser,
                   session: AsyncSession = Depends(get_session)):
    if not ai.ai_configured():
        raise HTTPException(400, "ИИ не настроен: задайте OPENROUTER_API_KEY")
    allowed = await allowed_channel_ids(session, user, "reports.create")
    if body.channel_id:
        await check_channel(session, user, body.channel_id, "reports.create")
        allowed = [body.channel_id]
    if body.ids:
        q = select(Comment).where(Comment.id.in_(body.ids), Comment.is_ours.is_(False))
        if allowed is not None:
            q = q.where(Comment.channel_id.in_(allowed))
        comments = list((await session.execute(q)).scalars())
        try:
            n = await ai.classify_comments(session, comments)
        except ai.AiError as e:
            raise HTTPException(502, str(e))
        return {"classified": n}
    if body.reclassify and body.channel_id:
        await session.execute(update(Comment).where(Comment.channel_id == body.channel_id).values(ai_processed_at=None))
        await session.commit()
    count = (await session.execute(select(func.count()).select_from(
        ai.unclassified_query(allowed).subquery()))).scalar_one()
    bg.add_task(ai.classify_pending, 2000, allowed)
    return {"queued": min(count, 2000)}
