"""Получение обновлений: long polling (по умолчанию) или webhook."""
from __future__ import annotations

import asyncio
import logging

from ..config import settings
from .client import ALLOWED_UPDATES, TelegramError, get_bot
from .updates import handle_update

log = logging.getLogger("telegram.runner")

state = {"mode": settings.telegram_mode, "running": False, "last_error": None, "last_update_at": None}


async def run_polling(stop: asyncio.Event) -> None:
    bot = get_bot()
    if not bot:
        return
    try:
        await bot.call("deleteWebhook", {"drop_pending_updates": False})
        me = await bot.get_me(force=True)
        log.info("Polling as @%s", me.get("username"))
    except TelegramError as e:
        state["last_error"] = e.human
        log.error("Cannot start polling: %s", e)
    offset: int | None = None
    state["running"] = True
    while not stop.is_set():
        try:
            updates = await bot.call(
                "getUpdates",
                {"offset": offset, "timeout": 25, "allowed_updates": ALLOWED_UPDATES},
                timeout=40,
            )
            state["last_error"] = None
        except TelegramError as e:
            state["last_error"] = e.human
            if e.code == 409:
                log.error("Conflict: бот уже запущен в другом месте (getUpdates/webhook). %s", e)
            else:
                log.warning("getUpdates failed: %s", e)
            await asyncio.sleep(5)
            continue
        except asyncio.CancelledError:
            break
        for upd in updates:
            offset = upd["update_id"] + 1
            await handle_update(upd)
        if updates:
            from ..models import utcnow

            state["last_update_at"] = utcnow().isoformat()
    state["running"] = False


async def setup_webhook() -> None:
    bot = get_bot()
    if not bot:
        return
    url = settings.public_url.rstrip("/") + "/api/telegram/webhook"
    try:
        await bot.call("setWebhook", {
            "url": url,
            "secret_token": settings.webhook_secret,
            "allowed_updates": ALLOWED_UPDATES,
            "max_connections": 20,
        })
        await bot.get_me(force=True)
        state["running"] = True
        log.info("Webhook set to %s", url)
    except TelegramError as e:
        state["last_error"] = e.human
        log.error("setWebhook failed: %s", e)
