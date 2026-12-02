"""Сквозная проверка API без реального Telegram/OpenRouter.

Запуск:  .venv\\Scripts\\python -m pytest -q tests
"""
from __future__ import annotations

import asyncio
import os
import tempfile

os.environ["DATA_DIR"] = tempfile.mkdtemp(prefix="tgsmm-test-")
os.environ["BOT_TOKEN"] = ""
os.environ["OPENROUTER_API_KEY"] = ""
os.environ["ADMIN_PASSWORD"] = "Admin12345!"
os.environ["TELEGRAM_MODE"] = "off"

from fastapi.testclient import TestClient  # noqa: E402

from app.db import SessionLocal  # noqa: E402
from app.main import app  # noqa: E402
from app.models import Channel  # noqa: E402
from app.telegram.updates import handle_update  # noqa: E402

H = {"X-Requested-With": "tgsmm"}


def test_full_flow():
    with TestClient(app) as c:
        # CSRF
        assert c.post("/api/auth/login", json={"username": "admin", "password": "x"}).status_code == 403
        assert c.post("/api/auth/login", json={"username": "admin", "password": "bad"}, headers=H).status_code == 401
        r = c.post("/api/auth/login", json={"username": "admin", "password": "Admin12345!"}, headers=H)
        assert r.status_code == 200, r.text
        assert r.json()["must_change_password"] is True
        assert c.get("/api/channels").status_code == 403  # сначала смена пароля
        r = c.post("/api/auth/change-password", json={"old_password": "Admin12345!", "new_password": "NewPass123!"}, headers=H)
        assert r.status_code == 200, r.text
        assert c.get("/api/channels").status_code == 200

        # канал и группа обсуждения (имитация того, что бот уже обнаружил их)
        async def seed():
            async with SessionLocal() as s:
                ch = Channel(tg_chat_id=-1001, title="Test", status="active", bot_is_admin=True, can_post=True,
                             can_edit=True, can_delete=True, discussion_chat_id=-1002, bot_in_discussion=True,
                             bot_admin_in_discussion=True)
                s.add(ch)
                await s.commit()
                return ch.id
        ch_id = c.portal.call(seed)

        # пост, опубликованный вручную в Telegram, + автопересылка + комментарии
        c.portal.call(handle_update, {"update_id": 1, "channel_post": {
            "message_id": 10, "chat": {"id": -1001, "type": "channel"}, "date": 1764500000,
            "text": "Новый тариф", "entities": [{"type": "bold", "offset": 0, "length": 5}]}})
        c.portal.call(handle_update, {"update_id": 2, "message": {
            "message_id": 500, "chat": {"id": -1002, "type": "supergroup"}, "date": 1764500001,
            "is_automatic_forward": True, "forward_origin": {"type": "channel", "chat": {"id": -1001}, "message_id": 10},
            "text": "Новый тариф"}})
        for i, txt in enumerate(["Почему так дорого?!", "Спасибо, круто", "Не работает оплата"]):
            c.portal.call(handle_update, {"update_id": 3 + i, "message": {
                "message_id": 501 + i, "message_thread_id": 500, "chat": {"id": -1002, "type": "supergroup"},
                "date": 1764500010 + i, "from": {"id": 100 + i, "first_name": f"User{i}"},
                "reply_to_message": {"message_id": 500, "is_automatic_forward": True}, "text": txt}})

        posts = c.get(f"/api/posts?channel_id={ch_id}").json()
        assert posts["total"] == 1
        p = posts["items"][0]
        assert p["source"] == "telegram" and p["text"] == "<b>Новый</b> тариф" and p["comments_count"] == 3

        com = c.get(f"/api/comments?channel_id={ch_id}").json()
        assert com["total"] == 3 and all(x["post_id"] == p["id"] for x in com["items"])
        stats = c.get(f"/api/comments/stats?channel_id={ch_id}").json()
        assert stats["unclassified"] == 3

        cid = com["items"][0]["id"]
        assert c.patch(f"/api/comments/{cid}", json={"status": "ignored"}, headers=H).json()["status"] == "ignored"

        # черновик + валидация
        r = c.post("/api/posts", json={"channel_id": ch_id, "text": "<b>Черновик", "action": "draft"}, headers=H)
        assert r.status_code == 200
        v = c.post("/api/posts/validate", json={"text": "<b>Черновик"}, headers=H).json()
        assert v["errors"]
        r = c.post("/api/posts", json={"channel_id": ch_id, "text": "<b>x</b>", "action": "schedule",
                                        "scheduled_at": "2020-01-01T00:00:00Z"}, headers=H)
        assert r.status_code == 400

        # пользователи и доступ к каналам
        r = c.post("/api/users", json={"username": "moder", "role": "user",
                                        "access": [{"channel_id": ch_id, "role": "viewer"}]}, headers=H)
        assert r.status_code == 200, r.text
        temp = r.json()["temp_password"]
        uid = r.json()["id"]
        members = c.get(f"/api/channels/{ch_id}/members").json()
        assert any(m["user_id"] == uid and m["role"] == "viewer" for m in members)

        with TestClient(app) as c2:
            c2.post("/api/auth/login", json={"username": "moder", "password": temp}, headers=H)
            c2.post("/api/auth/change-password", json={"old_password": temp, "new_password": "Moder12345!"}, headers=H)
            assert [x["id"] for x in c2.get("/api/channels").json()] == [ch_id]
            assert c2.get(f"/api/comments?channel_id={ch_id}").status_code == 200
            # viewer не может модерировать и постить
            assert c2.patch(f"/api/comments/{cid}", json={"status": "read"}, headers=H).status_code == 403
            assert c2.post("/api/posts", json={"channel_id": ch_id, "text": "x"}, headers=H).status_code == 403
            assert c2.get("/api/users").status_code == 403
            # повышаем до модератора
            assert c.put(f"/api/channels/{ch_id}/members/{uid}", json={"role": "moderator"}, headers=H).status_code == 200
            assert c2.patch(f"/api/comments/{cid}", json={"status": "read"}, headers=H).status_code == 200
            # отзываем доступ
            c.put(f"/api/users/{uid}/access", json=[], headers=H)
            assert c2.get("/api/channels").json() == []
            assert c2.get(f"/api/comments?channel_id={ch_id}").status_code == 404

        d = c.get("/api/dashboard").json()
        assert d["comments_24h"] >= 0
        assert c.get("/api/audit").json()["total"] > 0
        assert c.get("/api/settings").json()["env"]["ai_configured"] is False
