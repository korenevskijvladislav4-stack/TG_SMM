from __future__ import annotations

import mimetypes
import secrets
from pathlib import Path

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse
from sqlalchemy.ext.asyncio import AsyncSession

from ..config import settings
from ..db import get_session
from ..deps import ActiveUser, allowed_channel_ids
from ..models import MediaFile, User

router = APIRouter(prefix="/media", tags=["media"])

KINDS = ("photo", "video", "animation", "document", "audio")


def detect_kind(mime: str, filename: str) -> str:
    ext = Path(filename).suffix.lower()
    if mime == "image/gif" or ext == ".gif":
        return "animation"
    if mime in ("image/jpeg", "image/png", "image/webp") or ext in (".jpg", ".jpeg", ".png", ".webp"):
        return "photo"
    if mime.startswith("video/") or ext in (".mp4", ".mov"):
        return "video"
    if mime.startswith("audio/") or ext in (".mp3", ".m4a", ".ogg"):
        return "audio"
    return "document"


def media_out(m: MediaFile) -> dict:
    return {"media_id": m.id, "kind": m.kind, "filename": m.filename, "size": m.size, "mime": m.mime,
            "url": f"/api/media/{m.id}"}


@router.post("")
async def upload(
    file: UploadFile = File(...),
    kind: str | None = Form(default=None),
    user: User = ActiveUser,
    session: AsyncSession = Depends(get_session),
):
    allowed = await allowed_channel_ids(session, user, "posts.write")
    if allowed is not None and not allowed:
        raise HTTPException(403, "Нет прав на создание постов")
    filename = Path(file.filename or "file").name[:200]
    mime = file.content_type or mimetypes.guess_type(filename)[0] or "application/octet-stream"
    k = kind if kind in KINDS else detect_kind(mime, filename)
    limit = settings.max_photo_bytes if k == "photo" else settings.max_file_bytes
    stored = secrets.token_hex(16) + Path(filename).suffix.lower()[:10]
    path = settings.uploads_dir / stored
    size = 0
    try:
        with open(path, "wb") as out:
            while chunk := await file.read(1024 * 1024):
                size += len(chunk)
                if size > limit:
                    raise HTTPException(413, f"Файл больше {limit // (1024 * 1024)} МБ — лимит Telegram Bot API для типа «{k}»")
                out.write(chunk)
    except HTTPException:
        path.unlink(missing_ok=True)
        raise
    if size == 0:
        path.unlink(missing_ok=True)
        raise HTTPException(400, "Пустой файл")
    m = MediaFile(kind=k, filename=filename, stored_name=stored, mime=mime, size=size, created_by=user.id)
    session.add(m)
    await session.commit()
    return media_out(m)


@router.get("/{media_id}")
async def download(media_id: int, user: User = ActiveUser, session: AsyncSession = Depends(get_session)):
    m = await session.get(MediaFile, media_id)
    if not m:
        raise HTTPException(404, "Файл не найден")
    path = settings.uploads_dir / m.stored_name
    if not path.exists():
        raise HTTPException(404, "Файл отсутствует на диске")
    return FileResponse(path, media_type=m.mime, filename=m.filename, content_disposition_type="inline")
