"""Публикация, редактирование и удаление постов в канале."""
from __future__ import annotations

import logging
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..config import settings
from ..models import Channel, MediaFile, Post, utcnow
from ..telegram.client import BotAPI, FileUpload, TelegramError
from ..telegram.formatting import CAPTION_LIMIT, TEXT_LIMIT, check_html

log = logging.getLogger("publisher")

SEND_METHOD = {
    "photo": "sendPhoto",
    "video": "sendVideo",
    "animation": "sendAnimation",
    "document": "sendDocument",
    "audio": "sendAudio",
}


class PostValidationError(ValueError):
    pass


def build_markup(buttons: list[list[dict]] | None) -> dict | None:
    rows = []
    for row in buttons or []:
        r = [{"text": b["text"].strip(), "url": b["url"].strip()} for b in row if b.get("text") and b.get("url")]
        if r:
            rows.append(r)
    return {"inline_keyboard": rows} if rows else None


async def load_media(session: AsyncSession, post: Post) -> list[MediaFile]:
    ids = [m["media_id"] for m in post.media or [] if m.get("media_id")]
    if not ids:
        return []
    rows = (await session.execute(select(MediaFile).where(MediaFile.id.in_(ids)))).scalars().all()
    by_id = {m.id: m for m in rows}
    missing = [i for i in ids if i not in by_id]
    if missing:
        raise PostValidationError(f"Файлы не найдены: {missing}")
    return [by_id[i] for i in ids]


def validate_post(text: str, media: list[MediaFile], buttons: list) -> list[str]:
    errors: list[str] = []
    length, html_errors = check_html(text)
    errors.extend(html_errors)
    if not media and not text.strip():
        errors.append("Пост пустой: добавьте текст или медиа")
    limit = CAPTION_LIMIT if media else TEXT_LIMIT
    if length > limit:
        what = "подписи к медиа" if media else "текста"
        errors.append(f"Длина {what} {length} превышает лимит Telegram {limit}")
    if len(media) > 10:
        errors.append("В альбоме максимум 10 файлов")
    if len(media) > 1:
        kinds = {m.kind for m in media}
        if "animation" in kinds:
            errors.append("GIF-анимации нельзя объединять в альбом")
        elif "document" in kinds and kinds != {"document"}:
            errors.append("Документы в альбоме можно сочетать только с документами")
        elif "audio" in kinds and kinds != {"audio"}:
            errors.append("Аудио в альбоме можно сочетать только с аудио")
        if build_markup(buttons):
            errors.append("Telegram не поддерживает кнопки у альбомов (несколько медиа)")
    for row in buttons or []:
        for b in row:
            url = (b.get("url") or "").strip()
            if (b.get("text") or url) and not (b.get("text") and url):
                errors.append("У каждой кнопки должны быть текст и ссылка")
            elif url and not url.startswith(("http://", "https://", "tg://")):
                errors.append(f"Некорректная ссылка кнопки: {url}")
    return errors


def _extract_file_id(msg: dict, kind: str) -> str | None:
    if kind == "photo" and msg.get("photo"):
        return msg["photo"][-1]["file_id"]
    obj = msg.get(kind)
    return obj.get("file_id") if isinstance(obj, dict) else None


def _input(m: MediaFile) -> tuple[str, FileUpload | None]:
    if m.tg_file_id:
        return m.tg_file_id, None
    path = settings.uploads_dir / m.stored_name
    if not path.exists():
        raise PostValidationError(f"Файл {m.filename} отсутствует на диске")
    return "", FileUpload(path, m.filename, m.mime)


async def publish(session: AsyncSession, bot: BotAPI, post: Post) -> None:
    """Отправляет пост в канал. Сохраняет результат/ошибку в post (коммит — на вызывающем)."""
    channel = await session.get(Channel, post.channel_id)
    if not channel or channel.status != "active":
        raise PostValidationError("Канал не подключён")
    media = await load_media(session, post)
    errors = validate_post(post.text or "", media, post.buttons)
    if errors:
        raise PostValidationError("; ".join(errors))

    base: dict[str, Any] = {
        "chat_id": channel.tg_chat_id,
        "disable_notification": post.disable_notification,
        "protect_content": post.protect_content,
    }
    markup = build_markup(post.buttons)
    text = post.text or ""

    if not media:
        msg = await bot.call("sendMessage", {
            **base, "text": text, "parse_mode": "HTML",
            "link_preview_options": {"is_disabled": post.disable_link_preview},
            "reply_markup": markup,
        })
        messages = [msg]
    elif len(media) == 1:
        m = media[0]
        file_id, upload = _input(m)
        params = {**base, "caption": text or None, "parse_mode": "HTML" if text else None, "reply_markup": markup}
        # файл с диска отправляется multipart-полем с именем типа медиа, иначе — по file_id
        params[m.kind] = None if upload else file_id
        files = {m.kind: upload} if upload else None
        msg = await bot.call(SEND_METHOD[m.kind], params, files=files)
        messages = [msg]
        fid = _extract_file_id(msg, m.kind)
        if fid and not m.tg_file_id:
            m.tg_file_id = fid
    else:
        items, files = [], {}
        for i, m in enumerate(media):
            file_id, upload = _input(m)
            item: dict[str, Any] = {"type": m.kind, "media": file_id}
            if upload:
                files[f"file{i}"] = upload
                item["media"] = f"attach://file{i}"
            if i == 0 and text:
                item["caption"] = text
                item["parse_mode"] = "HTML"
            items.append(item)
        messages = await bot.call("sendMediaGroup", {**base, "media": items}, files=files or None)
        for msg, m in zip(messages, media):
            fid = _extract_file_id(msg, m.kind)
            if fid and not m.tg_file_id:
                m.tg_file_id = fid

    post.status = "published"
    post.published_at = utcnow()
    post.tg_message_id = messages[0]["message_id"]
    post.tg_message_ids = [m["message_id"] for m in messages]
    post.media_group_id = messages[0].get("media_group_id")
    post.error = None


async def edit_published(session: AsyncSession, bot: BotAPI, post: Post) -> None:
    """Редактирование уже опубликованного поста: текст/подпись и кнопки. Медиа не меняются."""
    channel = await session.get(Channel, post.channel_id)
    media = await load_media(session, post)
    errors = validate_post(post.text or "", media, post.buttons)
    if errors:
        raise PostValidationError("; ".join(errors))
    markup = build_markup(post.buttons)
    if media:
        await bot.call("editMessageCaption", {
            "chat_id": channel.tg_chat_id, "message_id": post.tg_message_id,
            "caption": post.text or "", "parse_mode": "HTML",
            "reply_markup": markup if len(media) == 1 else None,
        })
    else:
        await bot.call("editMessageText", {
            "chat_id": channel.tg_chat_id, "message_id": post.tg_message_id,
            "text": post.text, "parse_mode": "HTML",
            "link_preview_options": {"is_disabled": post.disable_link_preview},
            "reply_markup": markup or {"inline_keyboard": []},
        })


async def delete_published(session: AsyncSession, bot: BotAPI, post: Post) -> None:
    channel = await session.get(Channel, post.channel_id)
    ids = post.tg_message_ids or ([post.tg_message_id] if post.tg_message_id else [])
    if not ids:
        return
    try:
        await bot.call("deleteMessages", {"chat_id": channel.tg_chat_id, "message_ids": ids})
    except TelegramError as e:
        if "not found" in e.description.lower():
            return  # уже удалено вручную
        raise


async def publish_by_id(session: AsyncSession, bot: BotAPI, post_id: int) -> Post:
    """Публикация с защитой от двойной отправки (статус publishing выставляется атомарно)."""
    from sqlalchemy import update

    res = await session.execute(
        update(Post)
        .where(Post.id == post_id, Post.status.in_(["draft", "scheduled", "failed"]))
        .values(status="publishing")
    )
    await session.commit()
    post = await session.get(Post, post_id)
    if res.rowcount != 1:
        raise PostValidationError(f"Пост нельзя опубликовать в статусе «{post.status if post else '?'}»")
    await session.refresh(post)
    try:
        await publish(session, bot, post)
    except (TelegramError, PostValidationError) as e:
        post.status = "failed"
        post.error = e.human if isinstance(e, TelegramError) else str(e)
        await session.commit()
        raise
    except Exception as e:
        log.exception("publish failed")
        post.status = "failed"
        post.error = f"Внутренняя ошибка: {e!r}"
        await session.commit()
        raise
    await session.commit()
    return post
