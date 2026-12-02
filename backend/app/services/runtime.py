"""Настройки, изменяемые из веб-интерфейса (хранятся в БД)."""
from __future__ import annotations

from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from ..config import settings
from ..models import AppSetting

KEY = "runtime"


def defaults() -> dict[str, Any]:
    return {
        "ai_model_classify": settings.ai_model_classify,
        "ai_model_report": settings.ai_model_report,
        "auto_classify": True,
        "classify_interval_min": 5,
        "report_hour": 9,  # час (по settings.timezone) для ежедневных авто-отчётов
        "report_max_comments": 2000,
        "ai_global_context": "",  # общий контекст бизнеса для всех каналов
        "report_notify_chat_id": "",  # чат/пользователь Telegram для доставки ежедневных сводок
        "anonymize_authors": True,  # не передавать имена авторов в ИИ
    }


async def get_runtime(session: AsyncSession) -> dict[str, Any]:
    row = await session.get(AppSetting, KEY)
    data = defaults()
    if row and isinstance(row.value, dict):
        data.update({k: v for k, v in row.value.items() if k in data})
    return data


async def set_runtime(session: AsyncSession, patch: dict[str, Any]) -> dict[str, Any]:
    current = await get_runtime(session)
    current.update({k: v for k, v in patch.items() if k in current and v is not None})
    row = await session.get(AppSetting, KEY)
    if row:
        row.value = dict(current)
    else:
        session.add(AppSetting(key=KEY, value=dict(current)))
    await session.commit()
    return current
