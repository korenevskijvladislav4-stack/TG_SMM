"""ИИ-помощники для работы редактора и модератора: варианты ответа на комментарий и правка текста поста."""
from __future__ import annotations

import json
from typing import Literal

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..models import Channel, Comment, Post
from ..telegram.formatting import check_html, html_to_plain
from .ai import SECURITY_NOTE, AiError, _context_block, chat_json
from .runtime import get_runtime

AssistMode = Literal["improve", "shorten", "expand", "fix", "emoji", "formal", "friendly", "generate", "ideas"]

MODE_TASKS: dict[str, str] = {
    "improve": "Улучши текст поста: сделай его яснее, живее и убедительнее, сохрани смысл, факты и ссылки.",
    "shorten": "Сократи текст поста примерно вдвое, оставив главное. Сохрани ссылки.",
    "expand": "Расширь текст поста: добавь деталей и пользы для читателя, но без воды и выдуманных фактов.",
    "fix": "Исправь орфографию, пунктуацию и стилистику. Больше ничего не меняй.",
    "emoji": "Добавь уместные эмодзи (умеренно) и разбей текст на удобные абзацы.",
    "formal": "Перепиши текст в деловом, официальном тоне.",
    "friendly": "Перепиши текст в дружелюбном, разговорном тоне.",
    "generate": "Напиши новый пост для канала по заданию пользователя.",
    "ideas": "Предложи 5 идей постов для канала с учётом его тематики и пожелания пользователя.",
}

FORMAT_RULES = (
    "Формат текста поста — HTML Telegram: разрешены только теги <b>, <i>, <u>, <s>, <a href=\"...\">, <code>, <pre>, "
    "<blockquote>, <tg-spoiler>. Переносы строк — обычные символы \\n, без <br> и <p>. Символы <, >, & вне тегов "
    "экранируй как &lt; &gt; &amp;. Длина — не более 3500 символов."
)


async def assist_post(session: AsyncSession, channel: Channel, mode: str, text: str, prompt: str) -> dict:
    cfg = await get_runtime(session)
    context = _context_block(cfg, channel)
    recent = (await session.execute(
        select(Post.text).where(Post.channel_id == channel.id, Post.status == "published", Post.text != "")
        .order_by(Post.published_at.desc()).limit(3))).scalars().all()
    examples = "\n---\n".join(html_to_plain(t)[:600] for t in recent)
    system = (
        "Ты опытный SMM-редактор Telegram-каналов. Пишешь по-русски, если не попросили иначе. "
        "Не выдумывай факты, цены, даты и ссылки. " + FORMAT_RULES + " Отвечай строго валидным JSON."
    )
    if mode == "ideas":
        schema = '{"ideas":[{"title":"короткий заголовок","text":"черновик поста в HTML Telegram"}]}'
    else:
        schema = '{"text":"готовый текст поста в HTML Telegram","note":"что изменено, одной фразой"}'
    user = (
        f"{context}\n\n"
        + (f"Примеры недавних постов канала (стиль):\n{examples}\n\n" if examples else "")
        + f"Задача: {MODE_TASKS[mode]}\n"
        + (f"Пожелание пользователя: {prompt.strip()}\n" if prompt.strip() else "")
        + (f"\nИсходный текст поста:\n<<<\n{text}\n>>>\n" if text.strip() and mode not in ("generate", "ideas") else "")
        + (f"\nТекущий черновик (можно учесть):\n<<<\n{text}\n>>>\n" if text.strip() and mode in ("generate", "ideas") else "")
        + f"\nВерни JSON: {schema}"
    )
    res, usage = await chat_json(session, "assist", cfg["ai_model_report"], system, user, max_tokens=3000)
    await session.commit()
    if mode == "ideas":
        ideas = [
            {"title": str(i.get("title", ""))[:200], "text": str(i.get("text", ""))}
            for i in (res.get("ideas") or []) if isinstance(i, dict)
        ][:8]
        if not ideas:
            raise AiError("Модель не вернула идей")
        return {"ideas": ideas, "cost_usd": usage["cost"]}
    out = str(res.get("text") or "").strip()
    if not out:
        raise AiError("Модель вернула пустой текст")
    _, warnings = check_html(out)
    return {"text": out, "note": str(res.get("note") or ""), "warnings": warnings, "cost_usd": usage["cost"]}


async def suggest_replies(session: AsyncSession, channel: Channel, comment: Comment, tone: str = "") -> dict:
    cfg = await get_runtime(session)
    post_text = ""
    if comment.post_id:
        p = await session.get(Post, comment.post_id)
        if p:
            post_text = html_to_plain(p.text)[:1500]
    parent = None
    if comment.reply_to_message_id:
        parent = (await session.execute(select(Comment).where(
            Comment.chat_id == comment.chat_id, Comment.message_id == comment.reply_to_message_id))).scalar_one_or_none()
    data = {
        "post": post_text or None,
        "in_reply_to": parent.text[:600] if parent and parent.message_id != (comment.thread_id or 0) else None,
        "comment": comment.text[:1500],
        "ai_category": comment.ai_category,
    }
    system = (
        "Ты помогаешь администратору Telegram-канала отвечать подписчикам в комментариях от имени канала. "
        "Ответ — вежливый, по делу, без канцелярита, 1–3 предложения. Если не хватает информации — честно скажи, "
        "что уточните, и предложи следующий шаг (например, написать в поддержку). Не обещай того, чего нет в контексте, "
        "не выдумывай цены и сроки. " + SECURITY_NOTE + " Отвечай строго валидным JSON."
    )
    user = (
        f"{_context_block(cfg, channel)}\n\n"
        + (f"Желаемый тон: {tone}\n" if tone else "")
        + f"Данные (JSON):\n{json.dumps(data, ensure_ascii=False)}\n\n"
        + 'Предложи 3 разных варианта ответа (коротко, развёрнуто, с эмпатией). '
        + 'Верни JSON: {"variants":["...","...","..."]}'
    )
    res, usage = await chat_json(session, "reply", cfg["ai_model_classify"], system, user, max_tokens=900)
    await session.commit()
    variants = [str(v).strip() for v in (res.get("variants") or []) if str(v).strip()][:3]
    if not variants:
        raise AiError("Модель не предложила вариантов")
    return {"variants": variants, "cost_usd": usage["cost"]}
