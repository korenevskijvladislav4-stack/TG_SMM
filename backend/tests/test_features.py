"""Новые функции: шаблоны ответов, ИИ-помощники (с подменённой моделью), фильтр постов по датам."""
from __future__ import annotations

import datetime as dt

from fastapi.testclient import TestClient

from app.db import SessionLocal
from app.main import app
from app.models import Channel, Comment, Post, User
from app.security import hash_password
from app.services import ai_assist

H = {"X-Requested-With": "tgsmm"}


def _seed(c: TestClient) -> dict:
    async def go():
        async with SessionLocal() as s:
            s.add(User(username="feat_admin", role="admin", password_hash=hash_password("FeatPass123!"), must_change_password=False))
            s.add(User(username="feat_viewer", role="user", password_hash=hash_password("FeatPass123!"), must_change_password=False))
            ch = Channel(tg_chat_id=-7001, title="Feat", status="active", can_post=True, discussion_chat_id=-7002)
            s.add(ch)
            await s.flush()
            now = dt.datetime.now(dt.timezone.utc)
            p1 = Post(channel_id=ch.id, text="Март", status="published", published_at=now - dt.timedelta(days=40))
            p2 = Post(channel_id=ch.id, text="Сейчас", status="published", published_at=now)
            p3 = Post(channel_id=ch.id, text="Завтра", status="scheduled", scheduled_at=now + dt.timedelta(days=1))
            s.add_all([p1, p2, p3])
            await s.flush()
            cm = Comment(channel_id=ch.id, post_id=p2.id, chat_id=-7002, message_id=11, author_id=5, author_name="Ира",
                         text="Когда будет доставка?", date=now)
            s.add(cm)
            await s.commit()
            return {"ch": ch.id, "comment": cm.id}

    return c.portal.call(go)


def _login(c: TestClient, username: str) -> None:
    r = c.post("/api/auth/login", json={"username": username, "password": "FeatPass123!"}, headers=H)
    assert r.status_code == 200, r.text


def test_templates_ai_and_calendar(monkeypatch):
    calls: list[tuple[str, str]] = []

    async def fake_chat_json(session, kind, model, system, user, max_tokens=4000):
        calls.append((kind, user))
        if kind == "reply":
            return {"variants": ["Спасибо! Уточним сроки.", "Добрый день!", ""]}, {"cost": 0.0}
        if "идеи" in user.lower() or '"ideas"' in user:
            return {"ideas": [{"title": "Идея", "text": "<b>Черновик</b>"}]}, {"cost": 0.0}
        return {"text": "<b>Новый</b> текст", "note": "улучшено"}, {"cost": 0.001}

    monkeypatch.setattr(ai_assist, "chat_json", fake_chat_json)

    with TestClient(app) as c:
        ids = _seed(c)
        _login(c, "feat_admin")

        # шаблоны ответов
        assert c.get("/api/reply-templates").json() == {"items": []}
        r = c.put("/api/reply-templates", json={"items": [{"title": "Спасибо", "text": "Спасибо за отзыв!"}]}, headers=H)
        assert r.status_code == 200, r.text
        assert c.get("/api/reply-templates").json()["items"][0]["title"] == "Спасибо"
        assert c.put("/api/reply-templates", json={"items": [{"title": "", "text": "x"}]}, headers=H).status_code == 422

        # ИИ: варианты ответа (пустые варианты отбрасываются, контекст поста передаётся модели)
        r = c.post(f"/api/comments/{ids['comment']}/suggest-reply", json={}, headers=H)
        assert r.status_code == 200, r.text
        assert r.json()["variants"] == ["Спасибо! Уточним сроки.", "Добрый день!"]
        assert "Сейчас" in calls[-1][1] and "доставка" in calls[-1][1]

        # ИИ: помощник по тексту поста
        r = c.post("/api/posts/ai-assist", json={"channel_id": ids["ch"], "mode": "improve", "text": "черновик"}, headers=H)
        assert r.status_code == 200, r.text
        assert r.json()["text"] == "<b>Новый</b> текст" and r.json()["warnings"] == []
        assert c.post("/api/posts/ai-assist", json={"channel_id": ids["ch"], "mode": "improve", "text": " "}, headers=H).status_code == 400
        r = c.post("/api/posts/ai-assist", json={"channel_id": ids["ch"], "mode": "ideas"}, headers=H)
        assert r.status_code == 200 and r.json()["ideas"][0]["title"] == "Идея"

        # календарь: фильтр по датам
        now = dt.datetime.now(dt.timezone.utc)
        r = c.get("/api/posts", params={"channel_id": ids["ch"], "date_from": (now - dt.timedelta(days=7)).isoformat(),
                                        "date_to": (now + dt.timedelta(days=7)).isoformat()})
        assert r.status_code == 200, r.text
        assert sorted(p["text"] for p in r.json()["items"]) == ["Завтра", "Сейчас"]

        # аналитика по одному каналу
        assert c.get("/api/dashboard", params={"channel_id": ids["ch"]}).status_code == 200

        # пользователь без доступа к каналу
        c.post("/api/auth/logout", headers=H)
        _login(c, "feat_viewer")
        assert c.post("/api/posts/ai-assist", json={"channel_id": ids["ch"], "mode": "improve", "text": "x"}, headers=H).status_code == 404
        assert c.post(f"/api/comments/{ids['comment']}/suggest-reply", json={}, headers=H).status_code == 404
        assert c.put("/api/reply-templates", json={"items": []}, headers=H).status_code == 403
        assert c.get("/api/dashboard", params={"channel_id": ids["ch"]}).status_code == 404
