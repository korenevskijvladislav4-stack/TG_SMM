from __future__ import annotations

import base64
import datetime as dt
import hashlib
import time
from collections import defaultdict

import bcrypt
import jwt

from .config import settings

COOKIE_NAME = "tgsmm_session"
CSRF_HEADER = "x-requested-with"
CSRF_VALUE = "tgsmm"

# ------------------------------------------------------------------ права
CHANNEL_ROLES = ("editor", "moderator", "viewer")
CHANNEL_PERMS: dict[str, set[str]] = {
    "editor": {"posts.read", "posts.write", "comments.read", "comments.moderate", "reports.read", "reports.create"},
    "moderator": {"posts.read", "comments.read", "comments.moderate", "reports.read", "reports.create"},
    "viewer": {"posts.read", "comments.read", "reports.read"},
}
ALL_CHANNEL_PERMS = set().union(*CHANNEL_PERMS.values())


def role_has(channel_role: str | None, perm: str) -> bool:
    if channel_role == "admin":
        return True
    return perm in CHANNEL_PERMS.get(channel_role or "", set())


# ------------------------------------------------------------------ пароли
def _prep(password: str) -> bytes:
    # bcrypt учитывает только первые 72 байта — предварительно хэшируем
    return base64.b64encode(hashlib.sha256(password.encode("utf-8")).digest())


def hash_password(password: str) -> str:
    return bcrypt.hashpw(_prep(password), bcrypt.gensalt(rounds=12)).decode()


def verify_password(password: str, hashed: str) -> bool:
    try:
        return bcrypt.checkpw(_prep(password), hashed.encode())
    except ValueError:
        return False


def validate_password_strength(password: str) -> str | None:
    if len(password) < 8:
        return "Пароль должен быть не короче 8 символов"
    if len(password) > 128:
        return "Пароль слишком длинный"
    if password.isdigit() or password.isalpha():
        return "Пароль должен содержать и буквы, и цифры/символы"
    return None


# ------------------------------------------------------------------ сессии
def create_token(user_id: int, token_version: int) -> str:
    now = dt.datetime.now(dt.timezone.utc)
    payload = {
        "sub": str(user_id),
        "ver": token_version,
        "iat": int(now.timestamp()),
        "exp": int((now + dt.timedelta(hours=settings.session_ttl_hours)).timestamp()),
    }
    return jwt.encode(payload, settings.secret_key, algorithm="HS256")


def decode_token(token: str) -> dict | None:
    try:
        return jwt.decode(token, settings.secret_key, algorithms=["HS256"])
    except jwt.PyJWTError:
        return None


# ------------------------------------------------------------------ защита от перебора
class LoginLimiter:
    """5 неудачных попыток за 15 минут на пару (ip, login) → блокировка на 15 минут."""

    MAX_FAILS = 5
    WINDOW = 15 * 60

    def __init__(self) -> None:
        self._fails: dict[str, list[float]] = defaultdict(list)

    def _key(self, ip: str, username: str) -> str:
        return f"{ip}|{username.lower()}"

    def _prune(self, key: str) -> list[float]:
        now = time.monotonic()
        arr = [t for t in self._fails[key] if now - t < self.WINDOW]
        self._fails[key] = arr
        return arr

    def blocked_for(self, ip: str, username: str) -> int:
        arr = self._prune(self._key(ip, username))
        if len(arr) >= self.MAX_FAILS:
            return int(self.WINDOW - (time.monotonic() - arr[0])) + 1
        return 0

    def fail(self, ip: str, username: str) -> None:
        self._fails[self._key(ip, username)].append(time.monotonic())

    def reset(self, ip: str, username: str) -> None:
        self._fails.pop(self._key(ip, username), None)


login_limiter = LoginLimiter()
