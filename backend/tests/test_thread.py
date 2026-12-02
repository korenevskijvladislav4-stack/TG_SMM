"""Сообщение из админки в ветку комментариев поста."""
from __future__ import annotations

from fastapi.testclient import TestClient

from app.api import comments as comments_api
from app.db import SessionLocal
from app.main import app
from app.models import Channel, Post, User
from app.security import hash_password

H = {"X-Requested-With": "tgsmm"}


class FakeBot:
    def __init__(self):
        self.calls = []

    async def call(self, method, params=None, files=None, timeout=None):
        self.calls.append((method, params))
        return {"message_id": 9001}

    async def get_me(self):
        return {"id": 1, "first_name": "Бот", "username": "test_bot"}


def test_write_to_post_thread(monkeypatch):
    bot = FakeBot()
    monkeypatch.setattr(comments_api, "require_bot", lambda: bot)

    with TestClient(app) as c:
        async def seed():
            async with SessionLocal() as s:
                s.add(User(username="thr_admin", role="admin", password_hash=hash_password("ThrPass123!"), must_change_password=False))
                ch = Channel(tg_chat_id=-9101, title="Thr", status="active", discussion_chat_id=-9102, bot_in_discussion=True)
                s.add(ch)
                await s.flush()
                known = Post(channel_id=ch.id, status="published", text="a", tg_message_id=1, discussion_message_id=77)
                unknown = Post(channel_id=ch.id, status="published", text="b", tg_message_id=2)
                s.add_all([known, unknown])
                await s.commit()
                return known.id, unknown.id

        known, unknown = c.portal.call(seed)
        assert c.post("/api/auth/login", json={"username": "thr_admin", "password": "ThrPass123!"}, headers=H).status_code == 200

        r = c.post("/api/comments/thread", json={"post_id": known, "text": "Спасибо всем за отзывы!"}, headers=H)
        assert r.status_code == 200, r.text
        method, params = bot.calls[-1]
        assert method == "sendMessage" and params["chat_id"] == -9102
        assert params["reply_parameters"]["message_id"] == 77
        assert r.json()["is_ours"] and r.json()["post_id"] == known

        # ветка поста неизвестна — понятная ошибка, в Telegram ничего не уходит
        n = len(bot.calls)
        r = c.post("/api/comments/thread", json={"post_id": unknown, "text": "x"}, headers=H)
        assert r.status_code == 400 and "Ветка" in r.json()["detail"]
        assert len(bot.calls) == n

        items = c.get("/api/comments", params={"post_id": known, "include_ours": "true"}).json()["items"]
        assert [i["text"] for i in items] == ["Спасибо всем за отзывы!"]
