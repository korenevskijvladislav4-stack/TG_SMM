from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from ..config import settings
from ..db import get_session
from ..deps import CurrentUser, channel_roles_map, client_ip
from ..models import User, utcnow
from ..security import (
    COOKIE_NAME,
    create_token,
    hash_password,
    login_limiter,
    validate_password_strength,
    verify_password,
)
from ..services.audit import audit

router = APIRouter(prefix="/auth", tags=["auth"])


class LoginIn(BaseModel):
    username: str = Field(min_length=1, max_length=64)
    password: str = Field(min_length=1, max_length=256)


class ChangePasswordIn(BaseModel):
    old_password: str
    new_password: str


async def user_out(session: AsyncSession, user: User) -> dict:
    return {
        "id": user.id,
        "username": user.username,
        "display_name": user.display_name,
        "role": user.role,
        "must_change_password": user.must_change_password,
        "channel_roles": {str(k): v for k, v in (await channel_roles_map(session, user)).items()},
    }


def _set_cookie(resp: Response, token: str) -> None:
    resp.set_cookie(
        COOKIE_NAME, token, httponly=True, samesite="lax", secure=settings.cookie_secure,
        max_age=settings.session_ttl_hours * 3600, path="/",
    )


@router.post("/login")
async def login(body: LoginIn, request: Request, response: Response, session: AsyncSession = Depends(get_session)):
    ip = client_ip(request)
    wait = login_limiter.blocked_for(ip, body.username)
    if wait:
        raise HTTPException(429, f"Слишком много попыток. Повторите через {wait // 60 + 1} мин.")
    user = (await session.execute(
        select(User).where(func.lower(User.username) == body.username.strip().lower()))).scalar_one_or_none()
    if not user or not verify_password(body.password, user.password_hash) or not user.is_active:
        login_limiter.fail(ip, body.username)
        audit(session, None, "auth.login_failed", ip=ip, login=body.username[:64])
        await session.commit()
        raise HTTPException(401, "Неверный логин или пароль")
    login_limiter.reset(ip, body.username)
    user.last_login_at = utcnow()
    audit(session, user, "auth.login", ip=ip)
    await session.commit()
    _set_cookie(response, create_token(user.id, user.token_version))
    return await user_out(session, user)


@router.post("/logout")
async def logout(response: Response):
    response.delete_cookie(COOKIE_NAME, path="/")
    return {"ok": True}


@router.post("/logout-all")
async def logout_all(response: Response, user: User = CurrentUser, session: AsyncSession = Depends(get_session)):
    user.token_version += 1
    await session.commit()
    response.delete_cookie(COOKIE_NAME, path="/")
    return {"ok": True}


@router.get("/me")
async def me(user: User = CurrentUser, session: AsyncSession = Depends(get_session)):
    return await user_out(session, user)


@router.post("/change-password")
async def change_password(
    body: ChangePasswordIn, request: Request, response: Response,
    user: User = CurrentUser, session: AsyncSession = Depends(get_session),
):
    if not verify_password(body.old_password, user.password_hash):
        raise HTTPException(400, "Текущий пароль неверен")
    if err := validate_password_strength(body.new_password):
        raise HTTPException(400, err)
    if body.new_password == body.old_password:
        raise HTTPException(400, "Новый пароль совпадает с текущим")
    user.password_hash = hash_password(body.new_password)
    user.must_change_password = False
    user.token_version += 1  # завершить остальные сессии
    audit(session, user, "auth.password_changed", "user", user.id, ip=client_ip(request))
    await session.commit()
    _set_cookie(response, create_token(user.id, user.token_version))
    return await user_out(session, user)
