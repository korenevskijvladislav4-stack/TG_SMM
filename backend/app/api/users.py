"""Управление пользователями и правами доступа к каналам (только администратор)."""
from __future__ import annotations

import re
import secrets
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from ..db import get_session
from ..deps import AdminUser, client_ip
from ..models import Channel, ChannelAccess, User
from ..security import hash_password, validate_password_strength
from ..services.audit import audit

router = APIRouter(prefix="/users", tags=["users"])

ChannelRole = Literal["editor", "moderator", "viewer"]


class AccessItem(BaseModel):
    channel_id: int
    role: ChannelRole


class UserCreate(BaseModel):
    username: str = Field(min_length=3, max_length=64)
    display_name: str | None = Field(default=None, max_length=128)
    password: str | None = None
    role: Literal["admin", "user"] = "user"
    access: list[AccessItem] = []


class UserPatch(BaseModel):
    display_name: str | None = Field(default=None, max_length=128)
    role: Literal["admin", "user"] | None = None
    is_active: bool | None = None


def _temp_password() -> str:
    return secrets.token_urlsafe(9) + "7a"


async def _out(session: AsyncSession, u: User) -> dict:
    rows = (await session.execute(
        select(ChannelAccess.channel_id, ChannelAccess.role).where(ChannelAccess.user_id == u.id))).all()
    return {
        "id": u.id, "username": u.username, "display_name": u.display_name, "role": u.role,
        "is_active": u.is_active, "must_change_password": u.must_change_password,
        "created_at": u.created_at, "last_login_at": u.last_login_at,
        "access": [{"channel_id": r.channel_id, "role": r.role} for r in rows],
    }


async def _admins_count(session: AsyncSession) -> int:
    return (await session.execute(
        select(func.count(User.id)).where(User.role == "admin", User.is_active.is_(True)))).scalar_one()


async def _set_access(session: AsyncSession, user: User, items: list[AccessItem], by: User) -> None:
    ids = {i.channel_id for i in items}
    if ids:
        existing = set((await session.execute(select(Channel.id).where(Channel.id.in_(ids)))).scalars())
        if missing := ids - existing:
            raise HTTPException(400, f"Каналы не найдены: {sorted(missing)}")
    await session.execute(delete(ChannelAccess).where(ChannelAccess.user_id == user.id))
    for i in {i.channel_id: i for i in items}.values():
        session.add(ChannelAccess(user_id=user.id, channel_id=i.channel_id, role=i.role, granted_by=by.id))


@router.get("")
async def list_users(admin: User = AdminUser, session: AsyncSession = Depends(get_session)):
    users = (await session.execute(select(User).order_by(User.username))).scalars().all()
    return [await _out(session, u) for u in users]


@router.post("")
async def create_user(body: UserCreate, request: Request, admin: User = AdminUser,
                      session: AsyncSession = Depends(get_session)):
    username = body.username.strip()
    if not re.fullmatch(r"[A-Za-z0-9_.\-@]{3,64}", username):
        raise HTTPException(400, "Логин: 3–64 символа, латиница, цифры и _ . - @")
    if (await session.execute(select(User.id).where(func.lower(User.username) == username.lower()))).first():
        raise HTTPException(409, "Пользователь с таким логином уже есть")
    temp = None
    if body.password:
        if err := validate_password_strength(body.password):
            raise HTTPException(400, err)
        password = body.password
    else:
        password = temp = _temp_password()
    user = User(username=username, display_name=body.display_name, role=body.role,
                password_hash=hash_password(password), must_change_password=True)
    session.add(user)
    await session.flush()
    if body.role == "user":
        await _set_access(session, user, body.access, admin)
    audit(session, admin, "user.created", "user", user.id, ip=client_ip(request), login=username, role=body.role,
          access=[a.model_dump() for a in body.access])
    await session.commit()
    out = await _out(session, user)
    out["temp_password"] = temp
    return out


@router.patch("/{user_id}")
async def patch_user(user_id: int, body: UserPatch, request: Request, admin: User = AdminUser,
                     session: AsyncSession = Depends(get_session)):
    user = await session.get(User, user_id)
    if not user:
        raise HTTPException(404, "Пользователь не найден")
    if user.id == admin.id and (body.is_active is False or body.role == "user"):
        raise HTTPException(400, "Нельзя отключить или понизить самого себя")
    if user.role == "admin" and (body.role == "user" or body.is_active is False) and await _admins_count(session) <= 1:
        raise HTTPException(400, "В системе должен остаться хотя бы один активный администратор")
    changes = body.model_dump(exclude_none=True)
    for k, v in changes.items():
        setattr(user, k, v)
    if body.is_active is False:
        user.token_version += 1
    audit(session, admin, "user.updated", "user", user.id, ip=client_ip(request), **changes)
    await session.commit()
    return await _out(session, user)


@router.put("/{user_id}/access")
async def set_access(user_id: int, items: list[AccessItem], request: Request, admin: User = AdminUser,
                     session: AsyncSession = Depends(get_session)):
    user = await session.get(User, user_id)
    if not user:
        raise HTTPException(404, "Пользователь не найден")
    await _set_access(session, user, items, admin)
    audit(session, admin, "user.access_changed", "user", user.id, ip=client_ip(request),
          access=[i.model_dump() for i in items])
    await session.commit()
    return await _out(session, user)


@router.post("/{user_id}/reset-password")
async def reset_password(user_id: int, request: Request, admin: User = AdminUser,
                         session: AsyncSession = Depends(get_session)):
    user = await session.get(User, user_id)
    if not user:
        raise HTTPException(404, "Пользователь не найден")
    temp = _temp_password()
    user.password_hash = hash_password(temp)
    user.must_change_password = True
    user.token_version += 1
    audit(session, admin, "user.password_reset", "user", user.id, ip=client_ip(request))
    await session.commit()
    return {"temp_password": temp}


@router.delete("/{user_id}")
async def delete_user(user_id: int, request: Request, admin: User = AdminUser,
                      session: AsyncSession = Depends(get_session)):
    user = await session.get(User, user_id)
    if not user:
        raise HTTPException(404, "Пользователь не найден")
    if user.id == admin.id:
        raise HTTPException(400, "Нельзя удалить самого себя")
    if user.role == "admin" and await _admins_count(session) <= 1:
        raise HTTPException(400, "Нельзя удалить последнего администратора")
    audit(session, admin, "user.deleted", "user", user.id, ip=client_ip(request), login=user.username)
    await session.delete(user)
    await session.commit()
    return {"ok": True}
