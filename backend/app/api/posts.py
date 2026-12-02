from __future__ import annotations

import datetime as dt
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from ..db import get_session
from ..deps import ActiveUser, allowed_channel_ids, check_channel, client_ip
from ..models import Comment, MediaFile, Post, User, utcnow
from ..services.audit import audit
from ..services.publisher import (
    PostValidationError,
    delete_published,
    edit_published,
    load_media,
    publish_by_id,
    validate_post,
)
from ..telegram.client import TelegramError, require_bot
from ..telegram.formatting import CAPTION_LIMIT, TEXT_LIMIT, check_html
from .media import media_out

router = APIRouter(prefix="/posts", tags=["posts"])


class Button(BaseModel):
    text: str = Field(max_length=64)
    url: str = Field(max_length=2048)


class MediaRef(BaseModel):
    media_id: int


class PostIn(BaseModel):
    channel_id: int
    text: str = Field(default="", max_length=20000)
    media: list[MediaRef] = []
    buttons: list[list[Button]] = []
    disable_notification: bool = False
    protect_content: bool = False
    disable_link_preview: bool = False
    scheduled_at: dt.datetime | None = None
    action: Literal["draft", "schedule", "publish"] = "draft"


class ValidateIn(BaseModel):
    text: str = ""
    media: list[MediaRef] = []
    buttons: list[list[Button]] = []


async def post_out(session: AsyncSession, p: Post, comments_count: int | None = None) -> dict:
    media = []
    ids = [m.get("media_id") for m in p.media or [] if m.get("media_id")]
    if ids:
        rows = {m.id: m for m in (await session.execute(select(MediaFile).where(MediaFile.id.in_(ids)))).scalars()}
        media = [media_out(rows[i]) for i in ids if i in rows]
    if comments_count is None:
        comments_count = (await session.execute(
            select(func.count(Comment.id)).where(Comment.post_id == p.id, Comment.is_ours.is_(False)))).scalar_one()
    author = await session.get(User, p.created_by) if p.created_by else None
    return {
        "id": p.id, "channel_id": p.channel_id, "status": p.status, "source": p.source, "text": p.text,
        "media": media, "buttons": p.buttons or [], "disable_notification": p.disable_notification,
        "protect_content": p.protect_content, "disable_link_preview": p.disable_link_preview,
        "scheduled_at": p.scheduled_at, "published_at": p.published_at, "tg_message_id": p.tg_message_id,
        "tg_media_note": p.tg_media_note, "reactions": p.reactions or {}, "error": p.error,
        "comments_count": comments_count, "has_discussion": bool(p.discussion_message_id),
        "created_by": author.username if author else None, "created_at": p.created_at, "updated_at": p.updated_at,
    }


def _apply(p: Post, body: PostIn) -> None:
    p.text = body.text
    p.media = [{"media_id": m.media_id} for m in body.media]
    p.buttons = [[b.model_dump() for b in row] for row in body.buttons if row]
    p.disable_notification = body.disable_notification
    p.protect_content = body.protect_content
    p.disable_link_preview = body.disable_link_preview
    p.scheduled_at = body.scheduled_at


async def _validate_or_400(session: AsyncSession, p: Post) -> None:
    try:
        media = await load_media(session, p)
    except PostValidationError as e:
        raise HTTPException(400, str(e))
    if errors := validate_post(p.text or "", media, p.buttons):
        raise HTTPException(400, "; ".join(errors))


def _check_schedule(body: PostIn) -> None:
    if body.action == "schedule":
        if not body.scheduled_at:
            raise HTTPException(400, "Укажите дату и время публикации")
        if body.scheduled_at.tzinfo is None:
            raise HTTPException(400, "Дата должна содержать часовой пояс")
        if body.scheduled_at < utcnow() + dt.timedelta(seconds=30):
            raise HTTPException(400, "Время публикации должно быть в будущем")


async def _do_publish(session: AsyncSession, post_id: int) -> Post:
    try:
        return await publish_by_id(session, require_bot(), post_id)
    except PostValidationError as e:
        raise HTTPException(400, str(e))
    except TelegramError as e:
        raise HTTPException(502, f"Telegram: {e.human}")


class AssistIn(BaseModel):
    channel_id: int
    mode: Literal["improve", "shorten", "expand", "fix", "emoji", "formal", "friendly", "generate", "ideas"]
    text: str = Field(default="", max_length=20000)
    prompt: str = Field(default="", max_length=2000)


@router.post("/ai-assist")
async def ai_assist(body: AssistIn, user: User = ActiveUser, session: AsyncSession = Depends(get_session)):
    from ..services.ai import AiError
    from ..services.ai_assist import assist_post

    channel = await check_channel(session, user, body.channel_id, "posts.write")
    if body.mode in ("generate", "ideas"):
        if not (body.prompt.strip() or body.text.strip() or body.mode == "ideas"):
            raise HTTPException(400, "Опишите, о чём написать пост")
    elif not body.text.strip():
        raise HTTPException(400, "Сначала напишите текст поста")
    try:
        return await assist_post(session, channel, body.mode, body.text, body.prompt)
    except AiError as e:
        raise HTTPException(502, str(e))


@router.post("/validate")
async def validate(body: ValidateIn, user: User = ActiveUser, session: AsyncSession = Depends(get_session)):
    p = Post(text=body.text, media=[{"media_id": m.media_id} for m in body.media],
             buttons=[[b.model_dump() for b in row] for row in body.buttons])
    try:
        media = await load_media(session, p)
    except PostValidationError as e:
        return {"length": 0, "limit": TEXT_LIMIT, "errors": [str(e)]}
    length, _ = check_html(body.text)
    return {"length": length, "limit": CAPTION_LIMIT if media else TEXT_LIMIT,
            "errors": validate_post(body.text, media, p.buttons)}


@router.get("")
async def list_posts(
    channel_id: int | None = None,
    status: str | None = None,
    q: str | None = None,
    date_from: dt.datetime | None = None,
    date_to: dt.datetime | None = None,
    limit: int = Query(50, le=500),
    offset: int = 0,
    user: User = ActiveUser,
    session: AsyncSession = Depends(get_session),
):
    allowed = await allowed_channel_ids(session, user, "posts.read")
    query = select(Post)
    if channel_id:
        await check_channel(session, user, channel_id, "posts.read")
        query = query.where(Post.channel_id == channel_id)
    elif allowed is not None:
        query = query.where(Post.channel_id.in_(allowed))
    if status:
        query = query.where(Post.status.in_(status.split(",")))
    else:
        query = query.where(Post.status != "deleted")
    if q:
        query = query.where(Post.text.ilike(f"%{q}%"))
    when = func.coalesce(Post.published_at, Post.scheduled_at, Post.created_at)
    if date_from:
        query = query.where(when >= date_from)
    if date_to:
        query = query.where(when < date_to)
    total = (await session.execute(select(func.count()).select_from(query.subquery()))).scalar_one()
    order = func.coalesce(Post.published_at, Post.scheduled_at, Post.created_at).desc()
    posts = (await session.execute(query.order_by(order).limit(limit).offset(offset))).scalars().all()
    counts = {}
    if posts:
        counts = dict((await session.execute(
            select(Comment.post_id, func.count(Comment.id))
            .where(Comment.post_id.in_([p.id for p in posts]), Comment.is_ours.is_(False)).group_by(Comment.post_id)
        )).all())
    return {"total": total, "items": [await post_out(session, p, counts.get(p.id, 0)) for p in posts]}


@router.get("/{post_id}")
async def get_post(post_id: int, user: User = ActiveUser, session: AsyncSession = Depends(get_session)):
    p = await session.get(Post, post_id)
    if not p:
        raise HTTPException(404, "Пост не найден")
    await check_channel(session, user, p.channel_id, "posts.read")
    return await post_out(session, p)


@router.post("")
async def create_post(body: PostIn, request: Request, user: User = ActiveUser,
                      session: AsyncSession = Depends(get_session)):
    channel = await check_channel(session, user, body.channel_id, "posts.write")
    if body.action != "draft" and (channel.status != "active" or not channel.can_post):
        raise HTTPException(400, "У бота нет права публикации в этом канале — проверьте настройки канала")
    _check_schedule(body)
    p = Post(channel_id=channel.id, created_by=user.id, updated_by=user.id, source="app")
    _apply(p, body)
    if body.action != "draft":
        await _validate_or_400(session, p)
    p.status = "scheduled" if body.action == "schedule" else "draft"
    session.add(p)
    await session.flush()
    audit(session, user, f"post.{body.action}", "post", p.id, ip=client_ip(request), channel=channel.title,
          scheduled_at=body.scheduled_at.isoformat() if body.scheduled_at and body.action == "schedule" else None)
    await session.commit()
    if body.action == "publish":
        p = await _do_publish(session, p.id)
    return await post_out(session, p)


@router.patch("/{post_id}")
async def update_post(post_id: int, body: PostIn, request: Request, user: User = ActiveUser,
                      session: AsyncSession = Depends(get_session)):
    p = await session.get(Post, post_id)
    if not p:
        raise HTTPException(404, "Пост не найден")
    channel = await check_channel(session, user, p.channel_id, "posts.write")
    if p.status in ("publishing", "deleted"):
        raise HTTPException(409, f"Пост в статусе «{p.status}» нельзя изменить")

    if p.status == "published":
        if [m.media_id for m in body.media] != [m.get("media_id") for m in p.media or []] and p.source == "app":
            raise HTTPException(400, "Медиа опубликованного поста изменить нельзя — только текст и кнопки")
        if not channel.can_edit:
            raise HTTPException(400, "У бота нет права редактировать сообщения в канале")
        old = (p.text, p.buttons, p.disable_link_preview)
        p.text = body.text
        p.buttons = [[b.model_dump() for b in row] for row in body.buttons if row]
        p.disable_link_preview = body.disable_link_preview
        try:
            if p.source == "telegram" and p.tg_media_note:
                await require_bot().call("editMessageCaption", {
                    "chat_id": channel.tg_chat_id, "message_id": p.tg_message_id, "caption": p.text, "parse_mode": "HTML"})
            else:
                await edit_published(session, require_bot(), p)
        except PostValidationError as e:
            p.text, p.buttons, p.disable_link_preview = old
            raise HTTPException(400, str(e))
        except TelegramError as e:
            if "not modified" not in e.description.lower():
                p.text, p.buttons, p.disable_link_preview = old
                raise HTTPException(502, f"Telegram: {e.human}")
        p.updated_by = user.id
        audit(session, user, "post.edited", "post", p.id, ip=client_ip(request), channel=channel.title)
        await session.commit()
        return await post_out(session, p)

    if body.channel_id != p.channel_id:
        await check_channel(session, user, body.channel_id, "posts.write")
        p.channel_id = body.channel_id
    _check_schedule(body)
    _apply(p, body)
    if body.action != "draft":
        await _validate_or_400(session, p)
    p.status = "scheduled" if body.action == "schedule" else "draft"
    p.error = None
    p.updated_by = user.id
    audit(session, user, f"post.{body.action}", "post", p.id, ip=client_ip(request), channel=channel.title)
    await session.commit()
    if body.action == "publish":
        p = await _do_publish(session, p.id)
    return await post_out(session, p)


@router.post("/{post_id}/publish")
async def publish_now(post_id: int, request: Request, user: User = ActiveUser,
                      session: AsyncSession = Depends(get_session)):
    p = await session.get(Post, post_id)
    if not p:
        raise HTTPException(404, "Пост не найден")
    channel = await check_channel(session, user, p.channel_id, "posts.write")
    audit(session, user, "post.publish", "post", p.id, ip=client_ip(request), channel=channel.title)
    await session.commit()
    p = await _do_publish(session, p.id)
    return await post_out(session, p)


@router.post("/{post_id}/unschedule")
async def unschedule(post_id: int, user: User = ActiveUser, session: AsyncSession = Depends(get_session)):
    p = await session.get(Post, post_id)
    if not p:
        raise HTTPException(404, "Пост не найден")
    await check_channel(session, user, p.channel_id, "posts.write")
    if p.status != "scheduled":
        raise HTTPException(409, "Пост не запланирован")
    p.status = "draft"
    await session.commit()
    return await post_out(session, p)


@router.post("/{post_id}/duplicate")
async def duplicate(post_id: int, user: User = ActiveUser, session: AsyncSession = Depends(get_session)):
    p = await session.get(Post, post_id)
    if not p:
        raise HTTPException(404, "Пост не найден")
    await check_channel(session, user, p.channel_id, "posts.write")
    n = Post(channel_id=p.channel_id, text=p.text, media=list(p.media or []), buttons=list(p.buttons or []),
             disable_notification=p.disable_notification, protect_content=p.protect_content,
             disable_link_preview=p.disable_link_preview, status="draft", source="app",
             created_by=user.id, updated_by=user.id)
    session.add(n)
    await session.commit()
    return await post_out(session, n)


@router.delete("/{post_id}")
async def delete_post(post_id: int, request: Request, from_telegram: bool = True, user: User = ActiveUser,
                      session: AsyncSession = Depends(get_session)):
    p = await session.get(Post, post_id)
    if not p:
        raise HTTPException(404, "Пост не найден")
    channel = await check_channel(session, user, p.channel_id, "posts.write")
    if p.status == "publishing":
        raise HTTPException(409, "Пост публикуется, попробуйте позже")
    if p.status == "published":
        if from_telegram:
            try:
                await delete_published(session, require_bot(), p)
            except TelegramError as e:
                raise HTTPException(502, f"Telegram: {e.human}")
        p.status = "deleted"
        audit(session, user, "post.deleted", "post", p.id, ip=client_ip(request), channel=channel.title,
              from_telegram=from_telegram)
    else:
        audit(session, user, "post.draft_deleted", "post", p.id, ip=client_ip(request), channel=channel.title)
        await session.delete(p)
    await session.commit()
    return {"ok": True}
