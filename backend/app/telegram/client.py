"""Тонкий асинхронный клиент Telegram Bot API (без сторонних фреймворков)."""
from __future__ import annotations

import asyncio
import json
import logging
from pathlib import Path
from typing import Any

import httpx

from ..config import settings

log = logging.getLogger("telegram")

ALLOWED_UPDATES = [
    "message",
    "edited_message",
    "channel_post",
    "edited_channel_post",
    "my_chat_member",
    "message_reaction_count",
]


class TelegramError(Exception):
    def __init__(self, code: int, description: str, retry_after: int | None = None):
        super().__init__(f"[{code}] {description}")
        self.code = code
        self.description = description
        self.retry_after = retry_after

    @property
    def human(self) -> str:
        d = self.description.lower()
        if "can't parse entities" in d:
            return "Ошибка разметки текста (проверьте закрытие HTML-тегов): " + self.description
        if "not enough rights" in d or "need administrator rights" in d:
            return "У бота недостаточно прав в чате: " + self.description
        if "message can't be deleted" in d:
            return "Telegram не даёт удалить сообщение (обычно оно старше 48 часов) — удалите вручную"
        if "message is not modified" in d:
            return "Изменений нет — сообщение уже в этом виде"
        if "chat not found" in d:
            return "Чат не найден: бот не добавлен в канал/группу или указан неверный ID"
        if "bot was kicked" in d:
            return "Бот удалён из чата — разблокируйте его (Участники → Удалённые) и добавьте снова администратором"
        if "bot is not a member" in d:
            return "Бот не состоит в чате — добавьте его администратором"
        return self.description


class FileUpload:
    def __init__(self, path: Path, filename: str, mime: str):
        self.path = path
        self.filename = filename
        self.mime = mime


def _form_value(v: Any) -> str:
    if isinstance(v, bool):
        return "true" if v else "false"
    if isinstance(v, (dict, list)):
        return json.dumps(v, ensure_ascii=False)
    return str(v)


class BotAPI:
    def __init__(self, token: str):
        self.token = token
        self.base = f"{settings.telegram_api_base}/bot{token}/"
        self._client = httpx.AsyncClient(timeout=httpx.Timeout(60.0, connect=15.0))
        self._me: dict | None = None

    async def close(self) -> None:
        await self._client.aclose()

    async def call(
        self,
        method: str,
        params: dict[str, Any] | None = None,
        files: dict[str, FileUpload] | None = None,
        timeout: float | None = None,
    ) -> Any:
        params = {k: v for k, v in (params or {}).items() if v is not None}
        for attempt in range(4):
            handles = []
            try:
                if files:
                    data = {k: _form_value(v) for k, v in params.items()}
                    mp = {}
                    for name, f in files.items():
                        h = open(f.path, "rb")
                        handles.append(h)
                        mp[name] = (f.filename, h, f.mime)
                    resp = await self._client.post(self.base + method, data=data, files=mp, timeout=timeout or 300)
                else:
                    resp = await self._client.post(self.base + method, json=params, timeout=timeout)
            except httpx.HTTPError as e:
                if attempt < 3:
                    await asyncio.sleep(1.5 * (attempt + 1))
                    continue
                raise TelegramError(0, f"Сеть недоступна: {e!r}") from e
            finally:
                for h in handles:
                    h.close()
            try:
                payload = resp.json()
            except ValueError:
                raise TelegramError(resp.status_code, f"Некорректный ответ Telegram (HTTP {resp.status_code})")
            if payload.get("ok"):
                return payload["result"]
            code = payload.get("error_code", resp.status_code)
            retry_after = (payload.get("parameters") or {}).get("retry_after")
            if code == 429 and retry_after and attempt < 3 and retry_after <= 60:
                log.warning("Flood control on %s, sleep %ss", method, retry_after)
                await asyncio.sleep(retry_after + 0.5)
                continue
            raise TelegramError(code, payload.get("description", "unknown error"), retry_after)
        raise TelegramError(0, "Превышено число повторов")

    async def get_me(self, force: bool = False) -> dict:
        if self._me is None or force:
            self._me = await self.call("getMe")
        return self._me


_bot: BotAPI | None = None


def get_bot() -> BotAPI | None:
    global _bot
    if not settings.bot_token:
        return None
    if _bot is None:
        _bot = BotAPI(settings.bot_token)
    return _bot


def require_bot() -> BotAPI:
    bot = get_bot()
    if bot is None:
        raise TelegramError(0, "BOT_TOKEN не задан в .env")
    return bot
