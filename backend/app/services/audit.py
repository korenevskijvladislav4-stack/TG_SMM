from __future__ import annotations

from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from ..models import AuditLog, User


def audit(
    session: AsyncSession,
    user: User | None,
    action: str,
    entity: str | None = None,
    entity_id: int | None = None,
    ip: str | None = None,
    **details: Any,
) -> None:
    """Добавляет запись в журнал (коммит — на стороне вызывающего)."""
    session.add(
        AuditLog(
            user_id=user.id if user else None,
            username=user.username if user else "system",
            action=action,
            entity=entity,
            entity_id=entity_id,
            details={k: v for k, v in details.items() if v is not None},
            ip=ip,
        )
    )
