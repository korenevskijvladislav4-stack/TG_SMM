from __future__ import annotations

import asyncio
import logging
import secrets
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy import func, select

from .api import admin, auth, channels, comments, media, posts, reports, templates, users
from .config import PROJECT_DIR, settings
from .db import SessionLocal, init_db
from .models import User
from .security import CSRF_HEADER, CSRF_VALUE, hash_password
from .services.scheduler import run_scheduler
from .telegram.client import get_bot
from .telegram.runner import run_polling, setup_webhook

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
log = logging.getLogger("app")
# httpx на уровне INFO пишет полный URL запроса, а в URL Bot API содержится токен бота
logging.getLogger("httpx").setLevel(logging.WARNING)
logging.getLogger("httpcore").setLevel(logging.WARNING)


async def bootstrap_admin() -> None:
    async with SessionLocal() as s:
        if (await s.execute(select(func.count(User.id)))).scalar_one():
            return
        password = settings.admin_password or secrets.token_urlsafe(10)
        s.add(User(username=settings.admin_username, display_name="Администратор", role="admin",
                   password_hash=hash_password(password), must_change_password=True))
        await s.commit()
        if not settings.admin_password:
            f = settings.data_dir / "INITIAL_ADMIN_PASSWORD.txt"
            f.write_text(f"login: {settings.admin_username}\npassword: {password}\n", encoding="utf-8")
            log.warning("Создан администратор '%s'. Временный пароль записан в %s", settings.admin_username, f)
        else:
            log.warning("Создан администратор '%s' (пароль из ADMIN_PASSWORD)", settings.admin_username)


@asynccontextmanager
async def lifespan(app: FastAPI):
    await init_db()
    await bootstrap_admin()
    stop = asyncio.Event()
    tasks = [asyncio.create_task(run_scheduler(stop), name="scheduler")]
    if get_bot():
        if settings.telegram_mode == "polling":
            tasks.append(asyncio.create_task(run_polling(stop), name="polling"))
        elif settings.telegram_mode == "webhook":
            await setup_webhook()
    else:
        log.warning("BOT_TOKEN не задан — работа с Telegram отключена")
    yield
    stop.set()
    for t in tasks:
        t.cancel()
    await asyncio.gather(*tasks, return_exceptions=True)
    if bot := get_bot():
        await bot.close()


app = FastAPI(title="TG SMM", lifespan=lifespan, docs_url="/api/docs", openapi_url="/api/openapi.json")

if settings.cors_origins:
    app.add_middleware(
        CORSMiddleware,
        allow_origins=[o.strip() for o in settings.cors_origins.split(",") if o.strip()],
        allow_credentials=True, allow_methods=["*"], allow_headers=["*"],
    )


@app.middleware("http")
async def security_middleware(request: Request, call_next):
    path = request.url.path
    # CSRF: изменяющие запросы к API должны содержать служебный заголовок (не отправляется кросс-доменно без CORS)
    if (path.startswith("/api/") and request.method not in ("GET", "HEAD", "OPTIONS")
            and path != "/api/telegram/webhook"
            and request.headers.get(CSRF_HEADER) != CSRF_VALUE):
        return JSONResponse({"detail": "CSRF check failed"}, status_code=403)
    response = await call_next(request)
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "DENY")
    response.headers.setdefault("Referrer-Policy", "same-origin")
    if path.startswith("/api/"):
        response.headers.setdefault("Cache-Control", "no-store")
    return response


for r in (auth.router, users.router, channels.router, posts.router, media.router, comments.router,
          reports.router, templates.router, admin.router):
    app.include_router(r, prefix="/api")


@app.get("/api/health")
async def health():
    return {"ok": True}


# ---------------------------------------------------------------- фронтенд (собранный Vite)
DIST = PROJECT_DIR / "frontend" / "dist"
if DIST.exists():
    app.mount("/assets", StaticFiles(directory=DIST / "assets"), name="assets")

    @app.api_route("/{full_path:path}", methods=["GET", "HEAD"], include_in_schema=False)
    async def spa(full_path: str):
        if full_path.startswith("api/"):
            return JSONResponse({"detail": "Not found"}, status_code=404)
        candidate = (DIST / full_path).resolve()
        if full_path and candidate.is_file() and DIST.resolve() in candidate.parents:
            return FileResponse(candidate)
        # index.html всегда перепроверяется, иначе после обновления браузер покажет старый интерфейс
        return FileResponse(DIST / "index.html", headers={"Cache-Control": "no-cache"})
