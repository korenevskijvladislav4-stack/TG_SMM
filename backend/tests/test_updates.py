"""Приём комментариев: пост вышел до того, как бот попал в группу обсуждения."""
from __future__ import annotations

import pytest
from sqlalchemy import select

from app.db import SessionLocal, init_db
from app.models import Channel, Comment, Post
from app.telegram.updates import handle_update

CH, GRP = -1008001, -1008002


@pytest.mark.asyncio
async def test_comment_links_post_without_known_thread():
    await init_db()
    async with SessionLocal() as s:
        ch = Channel(tg_chat_id=CH, title="Upd", status="active", discussion_chat_id=GRP,
                     last_error="Группа обсуждения: Бот не состоит в чате")
        s.add(ch)
        await s.flush()
        post = Post(channel_id=ch.id, status="published", text="Старый пост", tg_message_id=42, tg_message_ids=[42])
        s.add(post)
        await s.commit()
        ch_id, post_id = ch.id, post.id

    # бота добавили в группу администратором
    await handle_update({"update_id": 1, "my_chat_member": {
        "chat": {"id": GRP, "type": "supergroup", "title": "Обсуждение Upd"},
        "new_chat_member": {"status": "administrator", "can_delete_messages": True, "can_restrict_members": True},
    }})
    # комментарий: корень ветки (автопересылка поста 42) приходит только в reply_to_message
    root = {"message_id": 500, "chat": {"id": GRP, "type": "supergroup"}, "is_automatic_forward": True,
            "sender_chat": {"id": CH, "type": "channel"},
            "forward_origin": {"type": "channel", "chat": {"id": CH}, "message_id": 42}}
    await handle_update({"update_id": 2, "message": {
        "message_id": 501, "message_thread_id": 500, "chat": {"id": GRP, "type": "supergroup"},
        "from": {"id": 77, "first_name": "Оля"}, "date": 1796100000, "text": "Когда доставка?",
        "reply_to_message": root,
    }})
    # ответ на комментарий в той же ветке — пост уже известен по номеру ветки
    await handle_update({"update_id": 3, "message": {
        "message_id": 502, "message_thread_id": 500, "chat": {"id": GRP, "type": "supergroup"},
        "from": {"id": 78, "first_name": "Пётр"}, "date": 1796100100, "text": "Тоже жду",
        "reply_to_message": {"message_id": 501, "message_thread_id": 500, "chat": {"id": GRP}},
    }})

    async with SessionLocal() as s:
        ch = await s.get(Channel, ch_id)
        assert ch.bot_admin_in_discussion and ch.can_ban_users and ch.discussion_title == "Обсуждение Upd"
        assert ch.last_error is None
        assert (await s.get(Post, post_id)).discussion_message_id == 500
        rows = (await s.execute(select(Comment).where(Comment.channel_id == ch_id).order_by(Comment.message_id))).scalars().all()
        assert [(c.text, c.post_id) for c in rows] == [("Когда доставка?", post_id), ("Тоже жду", post_id)]
        assert rows[1].reply_to_message_id == 501
