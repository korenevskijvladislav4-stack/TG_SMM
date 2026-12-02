"""Модель данных.

Все даты хранятся в UTC (без tz в БД) и возвращаются как aware-datetime в UTC.
"""
from __future__ import annotations

import datetime as dt
from typing import Any

from sqlalchemy import (
    JSON,
    BigInteger,
    Boolean,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    TypeDecorator,
    UniqueConstraint,
)
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column


def utcnow() -> dt.datetime:
    return dt.datetime.now(dt.timezone.utc)


class UTCDateTime(TypeDecorator):
    impl = DateTime
    cache_ok = True

    def process_bind_param(self, value, dialect):
        if value is None:
            return None
        if value.tzinfo is not None:
            value = value.astimezone(dt.timezone.utc).replace(tzinfo=None)
        return value

    def process_result_value(self, value, dialect):
        if value is None:
            return None
        return value.replace(tzinfo=dt.timezone.utc)


class Base(DeclarativeBase):
    type_annotation_map = {dt.datetime: UTCDateTime, dict[str, Any]: JSON, list[Any]: JSON}


# ---------------------------------------------------------------- пользователи
class User(Base):
    __tablename__ = "users"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    username: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    display_name: Mapped[str | None] = mapped_column(String(128))
    password_hash: Mapped[str] = mapped_column(String(255))
    # admin — полный доступ ко всему; user — только к выданным каналам (см. ChannelAccess)
    role: Mapped[str] = mapped_column(String(16), default="user")
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    must_change_password: Mapped[bool] = mapped_column(Boolean, default=False)
    # инкремент инвалидирует все выданные сессии пользователя
    token_version: Mapped[int] = mapped_column(Integer, default=0)
    created_at: Mapped[dt.datetime] = mapped_column(default=utcnow)
    last_login_at: Mapped[dt.datetime | None] = mapped_column()


# ---------------------------------------------------------------- каналы
class Channel(Base):
    __tablename__ = "channels"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    tg_chat_id: Mapped[int] = mapped_column(BigInteger, unique=True, index=True)
    title: Mapped[str] = mapped_column(String(255), default="")
    username: Mapped[str | None] = mapped_column(String(64))
    # pending — бот добавлен в канал, но канал ещё не подтверждён в UI
    # active — подключён; disconnected — бота удалили/лишили прав
    status: Mapped[str] = mapped_column(String(16), default="active", index=True)

    bot_is_admin: Mapped[bool] = mapped_column(Boolean, default=False)
    can_post: Mapped[bool] = mapped_column(Boolean, default=False)
    can_edit: Mapped[bool] = mapped_column(Boolean, default=False)
    can_delete: Mapped[bool] = mapped_column(Boolean, default=False)

    # Связанная группа обсуждения (комментарии)
    discussion_chat_id: Mapped[int | None] = mapped_column(BigInteger, index=True)
    discussion_title: Mapped[str | None] = mapped_column(String(255))
    bot_in_discussion: Mapped[bool] = mapped_column(Boolean, default=False)
    bot_admin_in_discussion: Mapped[bool] = mapped_column(Boolean, default=False)
    can_delete_comments: Mapped[bool] = mapped_column(Boolean, default=False)
    can_ban_users: Mapped[bool] = mapped_column(Boolean, default=False)

    # Описание канала для ИИ (тематика, продукт, тон) — улучшает сводки
    ai_context: Mapped[str] = mapped_column(Text, default="")
    auto_report_daily: Mapped[bool] = mapped_column(Boolean, default=False)

    last_checked_at: Mapped[dt.datetime | None] = mapped_column()
    last_error: Mapped[str | None] = mapped_column(Text)
    added_by: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    created_at: Mapped[dt.datetime] = mapped_column(default=utcnow)


class ChannelAccess(Base):
    """Права пользователя на конкретный канал.

    role:
      editor    — посты (создание/публикация/редактирование/удаление) + всё, что у moderator
      moderator — комментарии (ответ, статусы, удаление, бан) + ИИ-отчёты
      viewer    — только просмотр постов, комментариев и отчётов
    """

    __tablename__ = "channel_access"

    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    channel_id: Mapped[int] = mapped_column(ForeignKey("channels.id", ondelete="CASCADE"), primary_key=True)
    role: Mapped[str] = mapped_column(String(16), default="viewer")
    granted_by: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    created_at: Mapped[dt.datetime] = mapped_column(default=utcnow)


# ---------------------------------------------------------------- медиа
class MediaFile(Base):
    __tablename__ = "media_files"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    kind: Mapped[str] = mapped_column(String(16))  # photo | video | animation | document | audio
    filename: Mapped[str] = mapped_column(String(255))
    stored_name: Mapped[str] = mapped_column(String(255))
    mime: Mapped[str] = mapped_column(String(128), default="application/octet-stream")
    size: Mapped[int] = mapped_column(Integer, default=0)
    tg_file_id: Mapped[str | None] = mapped_column(String(255))  # после первой загрузки в Telegram
    created_by: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    created_at: Mapped[dt.datetime] = mapped_column(default=utcnow)


# ---------------------------------------------------------------- посты
class Post(Base):
    __tablename__ = "posts"
    __table_args__ = (Index("ix_posts_channel_msg", "channel_id", "tg_message_id"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    channel_id: Mapped[int] = mapped_column(ForeignKey("channels.id", ondelete="CASCADE"), index=True)
    # draft | scheduled | publishing | published | failed | deleted
    status: Mapped[str] = mapped_column(String(16), default="draft", index=True)
    # app — создан в приложении; telegram — опубликован напрямую в Telegram
    source: Mapped[str] = mapped_column(String(16), default="app")

    text: Mapped[str] = mapped_column(Text, default="")  # HTML (parse_mode=HTML)
    # [{"media_id": int, "kind": "photo"}]
    media: Mapped[list[Any]] = mapped_column(default=list)
    # [[{"text": "...", "url": "..."}]]
    buttons: Mapped[list[Any]] = mapped_column(default=list)
    disable_notification: Mapped[bool] = mapped_column(Boolean, default=False)
    protect_content: Mapped[bool] = mapped_column(Boolean, default=False)
    disable_link_preview: Mapped[bool] = mapped_column(Boolean, default=False)

    scheduled_at: Mapped[dt.datetime | None] = mapped_column(index=True)
    published_at: Mapped[dt.datetime | None] = mapped_column()
    tg_message_id: Mapped[int | None] = mapped_column(Integer)
    tg_message_ids: Mapped[list[Any]] = mapped_column(default=list)
    media_group_id: Mapped[str | None] = mapped_column(String(64))
    # id автоматически пересланного сообщения в группе обсуждения — корень ветки комментариев
    discussion_message_id: Mapped[int | None] = mapped_column(Integer, index=True)
    reactions: Mapped[dict[str, Any]] = mapped_column(default=dict)
    tg_media_note: Mapped[str | None] = mapped_column(String(64))  # тип медиа у постов из Telegram

    error: Mapped[str | None] = mapped_column(Text)
    created_by: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    updated_by: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    created_at: Mapped[dt.datetime] = mapped_column(default=utcnow)
    updated_at: Mapped[dt.datetime] = mapped_column(default=utcnow, onupdate=utcnow)


# ---------------------------------------------------------------- комментарии
class Comment(Base):
    __tablename__ = "comments"
    __table_args__ = (
        UniqueConstraint("chat_id", "message_id", name="uq_comment_chat_msg"),
        Index("ix_comments_channel_date", "channel_id", "date"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    channel_id: Mapped[int] = mapped_column(ForeignKey("channels.id", ondelete="CASCADE"), index=True)
    post_id: Mapped[int | None] = mapped_column(ForeignKey("posts.id", ondelete="SET NULL"), index=True)
    chat_id: Mapped[int] = mapped_column(BigInteger)
    message_id: Mapped[int] = mapped_column(Integer)
    thread_id: Mapped[int | None] = mapped_column(Integer)
    reply_to_message_id: Mapped[int | None] = mapped_column(Integer)

    author_id: Mapped[int | None] = mapped_column(BigInteger, index=True)
    author_name: Mapped[str] = mapped_column(String(255), default="")
    author_username: Mapped[str | None] = mapped_column(String(64))
    # True — ответ от имени канала/администрации (через приложение или как канал)
    is_ours: Mapped[bool] = mapped_column(Boolean, default=False)

    text: Mapped[str] = mapped_column(Text, default="")
    media_type: Mapped[str | None] = mapped_column(String(32))
    date: Mapped[dt.datetime] = mapped_column(default=utcnow)
    edited_at: Mapped[dt.datetime | None] = mapped_column()

    # new | read | answered | ignored | deleted
    status: Mapped[str] = mapped_column(String(16), default="new", index=True)

    # Разметка ИИ
    ai_category: Mapped[str | None] = mapped_column(String(32), index=True)
    ai_sentiment: Mapped[str | None] = mapped_column(String(16))  # positive | neutral | negative
    ai_toxic: Mapped[bool | None] = mapped_column(Boolean)
    ai_needs_reply: Mapped[bool | None] = mapped_column(Boolean)
    ai_priority: Mapped[str | None] = mapped_column(String(16))  # low | medium | high
    ai_summary: Mapped[str | None] = mapped_column(String(500))
    ai_processed_at: Mapped[dt.datetime | None] = mapped_column(index=True)

    answered_by: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    created_at: Mapped[dt.datetime] = mapped_column(default=utcnow)


# ---------------------------------------------------------------- отчёты ИИ
class AiReport(Base):
    __tablename__ = "ai_reports"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    channel_id: Mapped[int] = mapped_column(ForeignKey("channels.id", ondelete="CASCADE"), index=True)
    post_id: Mapped[int | None] = mapped_column(ForeignKey("posts.id", ondelete="SET NULL"))
    period_from: Mapped[dt.datetime] = mapped_column()
    period_to: Mapped[dt.datetime] = mapped_column()
    # pending | running | done | failed
    status: Mapped[str] = mapped_column(String(16), default="pending")
    is_auto: Mapped[bool] = mapped_column(Boolean, default=False)
    model: Mapped[str] = mapped_column(String(128), default="")
    comments_count: Mapped[int] = mapped_column(Integer, default=0)
    result: Mapped[dict[str, Any]] = mapped_column(default=dict)
    error: Mapped[str | None] = mapped_column(Text)
    prompt_tokens: Mapped[int] = mapped_column(Integer, default=0)
    completion_tokens: Mapped[int] = mapped_column(Integer, default=0)
    cost_usd: Mapped[float] = mapped_column(Float, default=0.0)
    created_by: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    created_at: Mapped[dt.datetime] = mapped_column(default=utcnow)
    finished_at: Mapped[dt.datetime | None] = mapped_column()


# ---------------------------------------------------------------- служебное
class AppSetting(Base):
    __tablename__ = "app_settings"

    key: Mapped[str] = mapped_column(String(64), primary_key=True)
    value: Mapped[dict[str, Any]] = mapped_column(default=dict)


class AuditLog(Base):
    __tablename__ = "audit_log"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), index=True)
    username: Mapped[str | None] = mapped_column(String(64))
    action: Mapped[str] = mapped_column(String(64), index=True)
    entity: Mapped[str | None] = mapped_column(String(32))
    entity_id: Mapped[int | None] = mapped_column(Integer)
    details: Mapped[dict[str, Any]] = mapped_column(default=dict)
    ip: Mapped[str | None] = mapped_column(String(64))
    created_at: Mapped[dt.datetime] = mapped_column(default=utcnow, index=True)


class AiUsage(Base):
    """Учёт расходов на ИИ (классификация + отчёты)."""

    __tablename__ = "ai_usage"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    kind: Mapped[str] = mapped_column(String(16))  # classify | report | test
    model: Mapped[str] = mapped_column(String(128))
    prompt_tokens: Mapped[int] = mapped_column(Integer, default=0)
    completion_tokens: Mapped[int] = mapped_column(Integer, default=0)
    cost_usd: Mapped[float] = mapped_column(Float, default=0.0)
    created_at: Mapped[dt.datetime] = mapped_column(default=utcnow, index=True)
