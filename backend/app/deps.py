from __future__ import annotations

from fastapi import Depends, HTTPException, Request
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from .db import get_session
from .models import Channel, ChannelAccess, User
from .security import COOKIE_NAME, role_has, decode_token

SessionDep = Depends(get_session)


async def get_current_user(request: Request, session: AsyncSession = SessionDep) -> User:
    token = request.cookies.get(COOKIE_NAME)
    if not token:
        raise HTTPException(401, "Требуется авторизация")
    payload = decode_token(token)
    if not payload:
        raise HTTPException(401, "Сессия истекла, войдите снова")
    user = await session.get(User, int(payload["sub"]))
    if not user or not user.is_active or user.token_version != payload.get("ver"):
        raise HTTPException(401, "Сессия недействительна")
    request.state.user = user
    return user


CurrentUser = Depends(get_current_user)


async def get_active_user(user: User = CurrentUser) -> User:
    """Пользователь, которому не нужно срочно сменить пароль."""
    if user.must_change_password:
        raise HTTPException(403, "Необходимо сменить пароль")
    return user


ActiveUser = Depends(get_active_user)


async def require_admin(user: User = ActiveUser) -> User:
    if user.role != "admin":
        raise HTTPException(403, "Доступно только администратору")
    return user


AdminUser = Depends(require_admin)


async def channel_role(session: AsyncSession, user: User, channel_id: int) -> str | None:
    if user.role == "admin":
        return "admin"
    acc = await session.get(ChannelAccess, (user.id, channel_id))
    return acc.role if acc else None


async def check_channel(session: AsyncSession, user: User, channel_id: int, perm: str) -> Channel:
    channel = await session.get(Channel, channel_id)
    if not channel:
        raise HTTPException(404, "Канал не найден")
    role = await channel_role(session, user, channel_id)
    if role is None:
        raise HTTPException(404, "Канал не найден")  # не раскрываем существование
    if not role_has(role, perm):
        raise HTTPException(403, "Недостаточно прав для этого действия в канале")
    return channel


async def allowed_channel_ids(session: AsyncSession, user: User, perm: str) -> list[int] | None:
    """None — доступ ко всем каналам (админ)."""
    if user.role == "admin":
        return None
    rows = (await session.execute(select(ChannelAccess).where(ChannelAccess.user_id == user.id))).scalars()
    return [r.channel_id for r in rows if role_has(r.role, perm)]


async def channel_roles_map(session: AsyncSession, user: User) -> dict[int, str]:
    if user.role == "admin":
        ids = (await session.execute(select(Channel.id))).scalars()
        return {i: "admin" for i in ids}
    rows = (await session.execute(select(ChannelAccess).where(ChannelAccess.user_id == user.id))).scalars()
    return {r.channel_id: r.role for r in rows}


def client_ip(request: Request) -> str:
    fwd = request.headers.get("x-forwarded-for")
    if fwd:
        return fwd.split(",")[0].strip()
    return request.client.host if request.client else "?"
