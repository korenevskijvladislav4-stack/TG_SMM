"""Утилиты командной строки.

  python -m app.cli create-admin <login> <password>
  python -m app.cli reset-password <login> <password>
"""
from __future__ import annotations

import asyncio
import sys

from sqlalchemy import func, select

from .db import SessionLocal, init_db
from .models import User
from .security import hash_password, validate_password_strength


async def main(argv: list[str]) -> int:
    if len(argv) != 3 or argv[0] not in ("create-admin", "reset-password"):
        print(__doc__)
        return 1
    cmd, login, password = argv
    if err := validate_password_strength(password):
        print(err)
        return 1
    await init_db()
    async with SessionLocal() as s:
        user = (await s.execute(select(User).where(func.lower(User.username) == login.lower()))).scalar_one_or_none()
        if cmd == "create-admin":
            if user:
                print("Пользователь уже существует")
                return 1
            s.add(User(username=login, role="admin", password_hash=hash_password(password)))
        else:
            if not user:
                print("Пользователь не найден")
                return 1
            user.password_hash = hash_password(password)
            user.token_version += 1
            user.is_active = True
        await s.commit()
    print("Готово")
    return 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main(sys.argv[1:])))
