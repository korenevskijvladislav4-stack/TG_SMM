import os
import tempfile

# Должно выполниться до импорта app.* (настройки кэшируются)
os.environ["DATA_DIR"] = tempfile.mkdtemp(prefix="tgsmm-test-")
os.environ["BOT_TOKEN"] = ""
os.environ["OPENROUTER_API_KEY"] = ""
os.environ["ADMIN_PASSWORD"] = "Admin12345!"
os.environ["TELEGRAM_MODE"] = "off"
