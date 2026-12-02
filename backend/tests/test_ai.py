"""Классификация и отчёт с подменённым OpenRouter."""
from __future__ import annotations

import datetime as dt
import json
import os
import tempfile

os.environ.setdefault("DATA_DIR", tempfile.mkdtemp(prefix="tgsmm-test-"))

import pytest  # noqa: E402

from app.db import SessionLocal, init_db  # noqa: E402
from app.models import AiReport, Channel, Comment, utcnow  # noqa: E402
from app.services import ai  # noqa: E402
from app.telegram.formatting import check_html, entities_to_html  # noqa: E402


def test_formatting():
    assert check_html("<b>ok</b> 👍")[1] == []
    assert check_html("<b>bad")[1]
    assert check_html("<div>x</div>")[1]
    assert check_html("👍")[0] == 2  # UTF-16
    assert entities_to_html("👍 bold", [{"type": "bold", "offset": 3, "length": 4}]) == "👍 <b>bold</b>"


def test_parse_json():
    assert ai._parse_json('```json\n{"a": 1}\n```') == {"a": 1}
    assert ai._parse_json('Вот ответ: {"a": 2} готово') == {"a": 2}


@pytest.mark.asyncio
async def test_report(monkeypatch):
    await init_db()

    async def fake_chat(session, kind, model, system, user, max_tokens=4000):
        if kind == "classify":
            items = json.loads(user.split("Комментарии (JSON):\n", 1)[1])
            return {"items": [{"id": it["id"], "category": "complaint" if "дорого" in it["text"] else "praise",
                               "sentiment": "negative" if "дорого" in it["text"] else "positive",
                               "toxic": False, "needs_reply": "дорого" in it["text"], "priority": "medium",
                               "summary": "s"} for it in items]}, {"prompt_tokens": 1, "completion_tokens": 1, "cost": 0.001}
        ids = [int(x) for x in __import__("re").findall(r"^\[(\d+)\]", user, flags=8)]
        return {"summary": "Жалуются на цены", "complaints": [
            {"title": "Цены", "count": 1, "severity": "medium", "comment_ids": ids[:1] + [999999]}]}, \
            {"prompt_tokens": 10, "completion_tokens": 5, "cost": 0.01}

    monkeypatch.setattr(ai, "chat_json", fake_chat)
    async with SessionLocal() as s:
        ch = Channel(tg_chat_id=-777, title="AI", status="active")
        s.add(ch)
        await s.flush()
        for i, t in enumerate(["Очень дорого", "Супер канал"]):
            s.add(Comment(channel_id=ch.id, chat_id=-778, message_id=i + 1, text=t, author_id=i + 1, author_name="x"))
        r = AiReport(channel_id=ch.id, period_from=utcnow() - dt.timedelta(days=1), period_to=utcnow() + dt.timedelta(minutes=1))
        s.add(r)
        await s.commit()
        rid = r.id
    await ai.run_report(rid)
    async with SessionLocal() as s:
        r = await s.get(AiReport, rid)
        assert r.status == "done", r.error
        assert r.result["stats"]["by_category"] == {"complaint": 1, "praise": 1}
        assert r.result["ai"]["summary"] == "Жалуются на цены"
        assert 999999 not in r.result["ai"]["complaints"][0]["comment_ids"]
        assert r.cost_usd == pytest.approx(0.01)
