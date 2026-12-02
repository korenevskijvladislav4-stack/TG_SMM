"""Публикация с подменённым Bot API: проверяем, какие запросы уходят в Telegram."""
from __future__ import annotations

import pytest

from app.config import settings
from app.db import SessionLocal, init_db
from app.models import Channel, MediaFile, Post
from app.services.publisher import PostValidationError, publish_by_id


class FakeBot:
    def __init__(self):
        self.calls = []
        self.n = 900

    async def call(self, method, params=None, files=None, timeout=None):
        self.calls.append((method, params, files))
        if method == "sendMediaGroup":
            out = []
            for _ in params["media"]:
                self.n += 1
                out.append({"message_id": self.n, "media_group_id": "g1", "photo": [{"file_id": f"F{self.n}"}]})
            return out
        self.n += 1
        return {"message_id": self.n, "photo": [{"file_id": "small"}, {"file_id": "big"}]}


@pytest.mark.asyncio
async def test_publish_text_and_album():
    await init_db()
    async with SessionLocal() as s:
        ch = Channel(tg_chat_id=-555, title="P", status="active", can_post=True)
        s.add(ch)
        await s.flush()
        files = []
        for i in range(2):
            name = f"t{i}.jpg"
            (settings.uploads_dir / name).write_bytes(b"x")
            m = MediaFile(kind="photo", filename=name, stored_name=name, mime="image/jpeg", size=1)
            s.add(m)
            files.append(m)
        await s.flush()
        p1 = Post(channel_id=ch.id, text="<b>Hi</b>", buttons=[[{"text": "Go", "url": "https://x.y"}]], status="draft")
        p2 = Post(channel_id=ch.id, text="Album", media=[{"media_id": m.id} for m in files], status="draft")
        p3 = Post(channel_id=ch.id, text="<b>broken", status="draft")
        s.add_all([p1, p2, p3])
        await s.commit()
        ids = (p1.id, p2.id, p3.id)

    bot = FakeBot()
    async with SessionLocal() as s:
        p = await publish_by_id(s, bot, ids[0])
        assert p.status == "published" and p.tg_message_id == 901
        method, params, _ = bot.calls[-1]
        assert method == "sendMessage" and params["parse_mode"] == "HTML"
        assert params["reply_markup"] == {"inline_keyboard": [[{"text": "Go", "url": "https://x.y"}]]}

        p = await publish_by_id(s, bot, ids[1])
        method, params, files_sent = bot.calls[-1]
        assert method == "sendMediaGroup" and len(params["media"]) == 2
        assert params["media"][0]["caption"] == "Album" and params["media"][1]["media"].startswith("attach://")
        assert set(files_sent) == {"file0", "file1"}
        assert p.tg_message_ids == [902, 903] and p.media_group_id == "g1"
        # второй раз пост не публикуется
        with pytest.raises(PostValidationError):
            await publish_by_id(s, bot, ids[1])

        with pytest.raises(PostValidationError):
            await publish_by_id(s, bot, ids[2])
        assert (await s.get(Post, ids[2])).status == "failed"

    async with SessionLocal() as s:
        mids = [m.tg_file_id for m in (await s.get(MediaFile, files[0].id),)]
        assert mids == ["F902"]
