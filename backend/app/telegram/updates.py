"""Обработка входящих обновлений Telegram.

Как устроены комментарии в Telegram:
  * у канала есть привязанная супергруппа «обсуждения» (linked_chat_id);
  * каждый пост канала автоматически пересылается в эту группу (is_automatic_forward=true);
  * комментарий — это сообщение в группе, у которого message_thread_id = id этой пересылки.
Бот получает сообщения группы, только если он в ней администратор (или у бота отключён privacy mode).
История до добавления бота через Bot API недоступна.
"""
from __future__ import annotations

import datetime as dt
import logging

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..db import SessionLocal
from ..models import Channel, Comment, Post, utcnow
from ..services.channels import find_channel_by_discussion, find_channel_by_tg
from .client import TelegramError, get_bot
from .formatting import entities_to_html

log = logging.getLogger("updates")

MEDIA_KINDS = ("photo", "video", "animation", "document", "audio", "voice", "video_note", "sticker", "poll", "location", "contact")


def _ts(unix: int | None) -> dt.datetime:
    return dt.datetime.fromtimestamp(unix, dt.timezone.utc) if unix else utcnow()


def _media_type(msg: dict) -> str | None:
    for k in MEDIA_KINDS:
        if k in msg:
            return k
    return None


def _msg_html(msg: dict) -> str:
    if "text" in msg:
        return entities_to_html(msg["text"], msg.get("entities"))
    if "caption" in msg:
        return entities_to_html(msg["caption"], msg.get("caption_entities"))
    return ""


async def handle_update(update: dict) -> None:
    async with SessionLocal() as session:
        try:
            if "my_chat_member" in update:
                await on_my_chat_member(session, update["my_chat_member"])
            elif "channel_post" in update:
                await on_channel_post(session, update["channel_post"])
            elif "edited_channel_post" in update:
                await on_channel_post(session, update["edited_channel_post"], edited=True)
            elif "message" in update:
                await on_group_message(session, update["message"])
            elif "edited_message" in update:
                await on_group_message(session, update["edited_message"], edited=True)
            elif "message_reaction_count" in update:
                await on_reaction_count(session, update["message_reaction_count"])
            await session.commit()
        except Exception:
            await session.rollback()
            log.exception("Failed to handle update %s", update.get("update_id"))


# ------------------------------------------------------------ бот добавлен/удалён
async def on_my_chat_member(session: AsyncSession, upd: dict) -> None:
    chat = upd["chat"]
    new = upd["new_chat_member"]
    status = new.get("status")
    if chat.get("type") == "channel":
        channel = await find_channel_by_tg(session, chat["id"])
        if status in ("administrator", "creator"):
            if not channel:
                channel = Channel(tg_chat_id=chat["id"], status="pending")
                session.add(channel)
                log.info("Discovered channel %s (%s)", chat.get("title"), chat["id"])
            elif channel.status == "disconnected":
                channel.status = "active"
            channel.title = chat.get("title") or channel.title
            channel.username = chat.get("username")
            channel.bot_is_admin = True
            channel.can_post = bool(new.get("can_post_messages")) or status == "creator"
            channel.can_edit = bool(new.get("can_edit_messages")) or status == "creator"
            channel.can_delete = bool(new.get("can_delete_messages")) or status == "creator"
            channel.last_checked_at = utcnow()
        elif channel:
            channel.bot_is_admin = channel.can_post = channel.can_edit = channel.can_delete = False
            if status in ("left", "kicked"):
                channel.status = "disconnected" if channel.status == "active" else channel.status
            channel.last_error = f"Бот потерял права в канале (статус: {status})"
            channel.last_checked_at = utcnow()
    elif chat.get("type") in ("group", "supergroup"):
        joined = status in ("member", "administrator", "restricted")
        channel = await find_channel_by_discussion(session, chat["id"])
        if not channel and joined and (bot := get_bot()):
            # группу могли привязать к каналу уже после последней проверки — узнаём канал из linked_chat_id
            try:
                info = await bot.call("getChat", {"chat_id": chat["id"]})
            except TelegramError:
                info = {}
            if info.get("linked_chat_id"):
                channel = await find_channel_by_tg(session, info["linked_chat_id"])
                if channel:
                    channel.discussion_chat_id = chat["id"]
        if channel:
            channel.bot_in_discussion = joined
            channel.bot_admin_in_discussion = status == "administrator"
            channel.can_delete_comments = bool(new.get("can_delete_messages")) and status == "administrator"
            channel.can_ban_users = bool(new.get("can_restrict_members")) and status == "administrator"
            channel.last_checked_at = utcnow()
            if joined:
                channel.discussion_title = chat.get("title") or channel.discussion_title
                if (channel.last_error or "").startswith("Группа обсуждения"):
                    channel.last_error = None
                log.info("Bot joined discussion group %s of channel %s as %s", chat["id"], channel.id, status)
            else:
                channel.last_error = f"Группа обсуждения: бот исключён из группы (статус: {status})"


# ------------------------------------------------------------ посты канала
async def _find_post(session: AsyncSession, channel_id: int, message_id: int) -> Post | None:
    post = (
        await session.execute(select(Post).where(Post.channel_id == channel_id, Post.tg_message_id == message_id))
    ).scalar_one_or_none()
    if post:
        return post
    # сообщение может быть не первым в альбоме
    recent = (
        await session.execute(
            select(Post).where(Post.channel_id == channel_id, Post.media_group_id.is_not(None))
            .order_by(Post.id.desc()).limit(50)
        )
    ).scalars()
    for p in recent:
        if message_id in (p.tg_message_ids or []):
            return p
    return None


async def on_channel_post(session: AsyncSession, msg: dict, edited: bool = False) -> None:
    channel = await find_channel_by_tg(session, msg["chat"]["id"])
    if not channel:
        return
    post = await _find_post(session, channel.id, msg["message_id"])
    text = _msg_html(msg)
    if post:
        if text:
            post.text = text
        return
    if edited:
        return
    mgid = msg.get("media_group_id")
    if mgid:
        grp = (
            await session.execute(select(Post).where(Post.channel_id == channel.id, Post.media_group_id == mgid))
        ).scalar_one_or_none()
        if grp:
            grp.tg_message_ids = sorted({*(grp.tg_message_ids or []), msg["message_id"]})
            grp.tg_message_id = min(grp.tg_message_ids)
            if text and not grp.text:
                grp.text = text
            return
    session.add(Post(
        channel_id=channel.id, status="published", source="telegram", text=text,
        published_at=_ts(msg.get("date")), tg_message_id=msg["message_id"],
        tg_message_ids=[msg["message_id"]], media_group_id=mgid, tg_media_note=_media_type(msg),
    ))


async def on_reaction_count(session: AsyncSession, upd: dict) -> None:
    channel = await find_channel_by_tg(session, upd["chat"]["id"])
    if not channel:
        return
    post = await _find_post(session, channel.id, upd["message_id"])
    if not post:
        return
    counts = {}
    for r in upd.get("reactions", []):
        t = r.get("type", {})
        key = t.get("emoji") or ("custom" if t.get("type") == "custom_emoji" else "paid")
        counts[key] = counts.get(key, 0) + r.get("total_count", 0)
    post.reactions = counts


# ------------------------------------------------------------ сообщения в группе обсуждения
async def _link_root(session: AsyncSession, channel: Channel | None, chat: dict, msg: dict) -> Post | None:
    """Связывает автопересылку поста в группу (корень ветки комментариев) с постом канала."""
    origin = msg.get("forward_origin") or {}
    src_chat = (origin.get("chat") or msg.get("forward_from_chat") or msg.get("sender_chat") or {}).get("id")
    src_msg = origin.get("message_id") or msg.get("forward_from_message_id")
    if not channel and src_chat:
        # группа обсуждения привязана позже — подхватываем автоматически
        channel = await find_channel_by_tg(session, src_chat)
        if channel and not channel.discussion_chat_id:
            channel.discussion_chat_id = chat["id"]
            channel.discussion_title = chat.get("title")
            channel.bot_in_discussion = True
    if not channel or not src_msg:
        return None
    post = await _find_post(session, channel.id, src_msg)
    if not post:
        post = Post(
            channel_id=channel.id, status="published", source="telegram", text=_msg_html(msg),
            published_at=_ts(msg.get("date")), tg_message_id=src_msg, tg_message_ids=[src_msg],
            media_group_id=msg.get("media_group_id"), tg_media_note=_media_type(msg),
        )
        session.add(post)
    if not post.discussion_message_id:
        post.discussion_message_id = msg["message_id"]
    return post


async def on_group_message(session: AsyncSession, msg: dict, edited: bool = False) -> None:
    chat = msg.get("chat", {})
    if chat.get("type") not in ("group", "supergroup"):
        return
    channel = await find_channel_by_discussion(session, chat["id"])

    # Автопересылка поста канала → корень ветки комментариев
    if msg.get("is_automatic_forward"):
        await _link_root(session, channel, chat, msg)
        return

    if not channel:
        return

    bot = get_bot()
    me = await bot.get_me() if bot else None
    sender = msg.get("from") or {}
    if me and sender.get("id") == me["id"]:
        return  # собственные сообщения бота сохраняются при отправке

    existing = (
        await session.execute(select(Comment).where(Comment.chat_id == chat["id"], Comment.message_id == msg["message_id"]))
    ).scalar_one_or_none()
    text = msg.get("text") or msg.get("caption") or ""
    if edited:
        if existing:
            existing.text = text
            existing.edited_at = _ts(msg.get("edit_date"))
            # текст изменился — переразметить ИИ
            existing.ai_processed_at = None
        return
    if existing:
        return

    # Определяем ветку (пост), к которой относится комментарий
    thread_id = msg.get("message_thread_id")
    reply = msg.get("reply_to_message") or {}
    if not thread_id and reply:
        thread_id = reply["message_id"] if reply.get("is_automatic_forward") else reply.get("message_thread_id")
    post_id = None
    if thread_id:
        post_id = (
            await session.execute(
                select(Post.id).where(Post.channel_id == channel.id, Post.discussion_message_id == thread_id)
            )
        ).scalar_one_or_none()
    if post_id is None and reply.get("is_automatic_forward"):
        # пост вышел до того, как бот попал в группу, — корень ветки приходит в reply_to_message
        post = await _link_root(session, channel, chat, reply)
        if post:
            await session.flush()
            post_id = post.id

    sender_chat = msg.get("sender_chat") or {}
    is_ours = sender_chat.get("id") in (channel.tg_chat_id, chat["id"])  # от имени канала или анонимный админ
    if sender_chat:
        author_name = sender_chat.get("title") or ""
        author_username = sender_chat.get("username")
        author_id = sender_chat.get("id")
    else:
        author_name = " ".join(x for x in (sender.get("first_name"), sender.get("last_name")) if x)
        author_username = sender.get("username")
        author_id = sender.get("id")

    reply_to = reply.get("message_id") if reply and not reply.get("is_automatic_forward") else None
    session.add(Comment(
        channel_id=channel.id, post_id=post_id, chat_id=chat["id"], message_id=msg["message_id"],
        thread_id=thread_id, reply_to_message_id=reply_to,
        author_id=author_id, author_name=author_name or "Без имени", author_username=author_username,
        is_ours=is_ours, text=text, media_type=_media_type(msg), date=_ts(msg.get("date")),
        status="read" if is_ours else "new",
    ))
    # Если администрация ответила прямо в Telegram — отмечаем исходный комментарий как отвеченный
    if is_ours and reply_to:
        parent = (
            await session.execute(select(Comment).where(Comment.chat_id == chat["id"], Comment.message_id == reply_to))
        ).scalar_one_or_none()
        if parent and parent.status in ("new", "read"):
            parent.status = "answered"
