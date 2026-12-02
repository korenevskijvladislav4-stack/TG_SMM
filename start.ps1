# Локальный запуск на Windows: ставит зависимости (при первом запуске), собирает UI и запускает сервер на http://localhost:8000
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path

if (-not (Test-Path "$root\.env")) {
    Copy-Item "$root\.env.example" "$root\.env"
    Write-Host "Создан .env из .env.example — впишите BOT_TOKEN и OPENROUTER_API_KEY и запустите снова." -ForegroundColor Yellow
    exit 1
}

Set-Location "$root\backend"
if (-not (Test-Path ".venv")) { python -m venv .venv }
& .\.venv\Scripts\python.exe -m pip install -q -r requirements.txt

Set-Location "$root\frontend"
if (-not (Test-Path "node_modules")) { npm install --no-fund --no-audit }
npm run build

Set-Location "$root\backend"
Write-Host "Открывайте http://localhost:8000" -ForegroundColor Green
& .\.venv\Scripts\python.exe -m uvicorn app.main:app --host 0.0.0.0 --port 8000
