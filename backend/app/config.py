"""Конфигурация приложения. Все значения читаются из переменных окружения / файла .env."""
from __future__ import annotations

import hashlib
import secrets
from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic_settings import BaseSettings, SettingsConfigDict

BACKEND_DIR = Path(__file__).resolve().parent.parent
PROJECT_DIR = BACKEND_DIR.parent


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=(str(PROJECT_DIR / ".env"), str(BACKEND_DIR / ".env")),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    app_name: str = "TG SMM"
    # Публичный адрес веб-интерфейса (нужен для webhook и заголовка HTTP-Referer в OpenRouter)
    public_url: str = "http://localhost:8000"

    # Секрет для подписи сессий. Если пуст — генерируется и сохраняется в data/secret.key
    secret_key: str = ""
    session_ttl_hours: int = 12
    cookie_secure: bool = False  # True за HTTPS

    data_dir: Path = BACKEND_DIR / "data"
    database_url: str = ""  # по умолчанию SQLite в data_dir

    # Telegram
    bot_token: str = ""
    telegram_mode: Literal["polling", "webhook", "off"] = "polling"
    webhook_secret: str = ""
    telegram_api_base: str = "https://api.telegram.org"

    # OpenRouter
    openrouter_api_key: str = ""
    openrouter_base_url: str = "https://openrouter.ai/api/v1"
    ai_model_classify: str = "anthropic/claude-haiku-5.5"
    ai_model_report: str = "anthropic/claude-sonnet-5.5"

    # Первый администратор (создаётся, если в БД нет пользователей)
    admin_username: str = "admin"
    admin_password: str = ""

    # Часовой пояс для ежедневных отчётов и отображения по умолчанию
    timezone: str = "Europe/Moscow"

    # Лимиты загрузки (байты) — ограничения Bot API
    max_photo_bytes: int = 10 * 1024 * 1024
    max_file_bytes: int = 50 * 1024 * 1024

    cors_origins: str = ""  # через запятую; для dev-режима Vite не нужен (используется proxy)

    @property
    def db_url(self) -> str:
        if self.database_url:
            return self.database_url
        return f"sqlite+aiosqlite:///{(self.data_dir / 'app.db').as_posix()}"

    @property
    def uploads_dir(self) -> Path:
        return self.data_dir / "uploads"


def _ensure_secret(s: Settings) -> None:
    s.data_dir.mkdir(parents=True, exist_ok=True)
    s.uploads_dir.mkdir(parents=True, exist_ok=True)
    if not s.secret_key:
        key_file = s.data_dir / "secret.key"
        if key_file.exists():
            s.secret_key = key_file.read_text(encoding="utf-8").strip()
        else:
            s.secret_key = secrets.token_urlsafe(48)
            key_file.write_text(s.secret_key, encoding="utf-8")
    if not s.webhook_secret:
        # детерминированно выводим из secret_key, чтобы не менялся между перезапусками
        s.webhook_secret = hashlib.sha256((s.secret_key + ":webhook").encode()).hexdigest()[:48]


@lru_cache
def get_settings() -> Settings:
    s = Settings()
    if not s.data_dir.is_absolute():
        s.data_dir = (BACKEND_DIR / s.data_dir).resolve()
    _ensure_secret(s)
    return s


settings = get_settings()
