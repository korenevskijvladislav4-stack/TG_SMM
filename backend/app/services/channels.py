"""Подключение каналов и проверка прав бота."""
from __future__ import annotations

import re
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..models import Channel, utcnow
from ..telegram.client import BotAPI, TelegramError


class ChannelRefError(ValueError):
    pass


def parse_channel_ref(ref: str) -> str | int:
    """Принимает @username, username, https://t.me/username или числовой ID (-100…)."""
    ref = (ref or "").strip()
    if not ref:
        raise ChannelRefError("Укажите @username, ссылку или ID канала")
    if re.match(r"^(https?://)?(t\.me|telegram\.me)/(\+|joinchat/)", ref):
        raise ChannelRefError(
            "Пригласительная ссылка не подходит. Для приватного канала добавьте бота администратором — "
            "канал появится в списке «Обнаруженные», либо укажите числовой ID канала (-100…)."
        )
    m = re.match(r"^(?:https?://)?(?:t\.me|telegram\.me)/(?:s/)?([A-Za-z0-9_]{4,})/?(?:\d+)?/?$", ref)
    if m:
        return "@" + m.group(1)
    if re.fullmatch(r"-?\d+", ref):
        n = int(ref)
        if n > 0:  # ID без префикса -100 (как показывают некоторые клиенты)
            n = int(f"-100{n}")
        return n
    if ref.startswith("@") and re.fullmatch(r"@[A-Za-z0-9_]{4,}", ref):
        return ref
    if re.fullmatch(r"[A-Za-z0-9_]{4,}", ref):
        return "@" + ref
    raise ChannelRefError("Не удалось распознать канал. Пример: @my_channel или -1001234567890")


async def inspect_channel(bot: BotAPI, chat_ref: str | int) -> dict[str, Any]:
    """Возвращает сведения о канале и правах бота в нём и в группе обсуждения."""
    me = await bot.get_me()
    chat = await bot.call("getChat", {"chat_id": chat_ref})
    if chat.get("type") != "channel":
        raise TelegramError(400, "Это не канал (тип: %s). Укажите канал, а не группу." % chat.get("type"))

    info: dict[str, Any] = {
        "tg_chat_id": chat["id"],
        "title": chat.get("title") or "",
        "username": chat.get("username"),
        "bot_is_admin": False,
        "can_post": False,
        "can_edit": False,
        "can_delete": False,
        "discussion_chat_id": chat.get("linked_chat_id"),
        "discussion_title": None,
        "bot_in_discussion": False,
        "bot_admin_in_discussion": False,
        "can_delete_comments": False,
        "can_ban_users": False,
        "last_error": None,
    }
    member = await bot.call("getChatMember", {"chat_id": chat["id"], "user_id": me["id"]})
    if member.get("status") == "administrator":
        info["bot_is_admin"] = True
        info["can_post"] = bool(member.get("can_post_messages"))
        info["can_edit"] = bool(member.get("can_edit_messages"))
        info["can_delete"] = bool(member.get("can_delete_messages"))
    elif member.get("status") == "creator":
        info.update(bot_is_admin=True, can_post=True, can_edit=True, can_delete=True)

    linked = chat.get("linked_chat_id")
    if linked:
        try:
            g = await bot.call("getChat", {"chat_id": linked})
            info["discussion_title"] = g.get("title")
            gm = await bot.call("getChatMember", {"chat_id": linked, "user_id": me["id"]})
            st = gm.get("status")
            info["bot_in_discussion"] = st in ("member", "administrator", "restricted")
            if st == "administrator":
                info["bot_admin_in_discussion"] = True
                info["can_delete_comments"] = bool(gm.get("can_delete_messages"))
                info["can_ban_users"] = bool(gm.get("can_restrict_members"))
        except TelegramError as e:
            info["last_error"] = f"Группа обсуждения: {e.human}"
    return info


def apply_info(channel: Channel, info: dict[str, Any]) -> None:
    for k, v in info.items():
        if hasattr(channel, k):
            setattr(channel, k, v)
    channel.last_checked_at = utcnow()


def readiness(channel: Channel, can_read_all_group_messages: bool = False) -> list[dict[str, Any]]:
    """Чек-лист для UI: что настроено и что нужно сделать."""
    comments_ok = channel.bot_admin_in_discussion or (channel.bot_in_discussion and can_read_all_group_messages)
    return [
        {"key": "admin", "ok": channel.bot_is_admin, "required": True,
         "title": "Бот — администратор канала",
         "hint": "Канал → Управление → Администраторы → Добавить → найдите бота."},
        {"key": "post", "ok": channel.can_post, "required": True,
         "title": "Право «Публикация сообщений»", "hint": "Включите у бота право публиковать сообщения."},
        {"key": "edit", "ok": channel.can_edit, "required": False,
         "title": "Право «Редактирование сообщений»", "hint": "Нужно для редактирования опубликованных постов."},
        {"key": "delete", "ok": channel.can_delete, "required": False,
         "title": "Право «Удаление сообщений»", "hint": "Нужно для удаления постов из приложения."},
        {"key": "discussion", "ok": bool(channel.discussion_chat_id), "required": False,
         "title": "К каналу привязана группа обсуждения",
         "hint": "Канал → Управление → Обсуждение → выберите/создайте группу. Без неё комментариев нет."},
        {"key": "discussion_bot", "ok": bool(comments_ok), "required": False,
         "title": "Бот в группе обсуждения и видит сообщения",
         "hint": "Добавьте бота в группу обсуждения администратором (или отключите privacy mode у бота в @BotFather → /setprivacy → Disable)."},
        {"key": "moderation", "ok": channel.can_delete_comments and channel.can_ban_users, "required": False,
         "title": "Права модерации в группе обсуждения",
         "hint": "Для удаления комментариев и блокировки авторов дайте боту права «Удаление сообщений» и «Блокировка пользователей»."},
    ]


async def find_channel_by_tg(session: AsyncSession, tg_chat_id: int) -> Channel | None:
    return (await session.execute(select(Channel).where(Channel.tg_chat_id == tg_chat_id))).scalar_one_or_none()


async def find_channel_by_discussion(session: AsyncSession, chat_id: int) -> Channel | None:
    return (
        await session.execute(select(Channel).where(Channel.discussion_chat_id == chat_id).limit(1))
    ).scalar_one_or_none()
