# Runs the Telegram bot on this PC in polling mode and exposes it with a
# Cloudflare quick tunnel. The tunnel URL changes every time you restart.
#
# Usage (from this folder):
#   powershell -ExecutionPolicy Bypass -File .\start-local.ps1
#
# Requirements:
#   - TELEGRAM_BOT_TOKEN is filled in .env (never commit it)
#   - .tools\cloudflared.exe exists

$ErrorActionPreference = "Stop"
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $here

function Fail($message) {
  Write-Host ""
  Write-Host $message -ForegroundColor Red
  exit 1
}

# 1. Check token without printing it.
$envFile = Join-Path $here ".env"
if (-not (Test-Path $envFile)) { Fail "Missing .env. Copy .env.example to .env and add your token." }

$tokenLine = Get-Content $envFile | Where-Object { $_ -match '^\s*TELEGRAM_BOT_TOKEN\s*=' } | Select-Object -First 1
$token = ""
if ($tokenLine) { $token = (($tokenLine -split '=', 2)[1]).Trim().Trim('"').Trim("'") }
if (-not $token) {
  Fail "TELEGRAM_BOT_TOKEN is empty in .env. Open the file, paste the token after TELEGRAM_BOT_TOKEN=, and save."
}

# 2. Make sure the local port is free.
$busy = Get-NetTCPConnection -State Listen -LocalPort 10000 -ErrorAction SilentlyContinue
if ($busy) { Fail "Port 10000 is already in use. Stop the other bot process and try again." }

# 3. Locate cloudflared.
$cloudflared = Join-Path $here ".tools\cloudflared.exe"
if (-not (Test-Path $cloudflared)) {
  Fail "Missing .tools\cloudflared.exe. Download it with: curl.exe -L -o .tools\cloudflared.exe https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe"
}

$outLog = Join-Path $here "cloudflared.out.log"
$errLog = Join-Path $here "cloudflared.err.log"
Remove-Item $outLog, $errLog -Force -ErrorAction SilentlyContinue

Write-Host "Starting Cloudflare tunnel..." -ForegroundColor Cyan
$tunnel = Start-Process -FilePath $cloudflared `
  -ArgumentList @("tunnel", "--url", "http://127.0.0.1:10000", "--no-autoupdate") `
  -RedirectStandardOutput $outLog -RedirectStandardError $errLog `
  -WindowStyle Hidden -PassThru

$url = $null
try {
  for ($i = 0; $i -lt 90; $i++) {
    Start-Sleep -Milliseconds 500
    if ($tunnel.HasExited) {
      $detail = ""
      if (Test-Path $errLog) { $detail = (Get-Content $errLog -Raw -ErrorAction SilentlyContinue).Trim() }
      Fail "cloudflared stopped before the tunnel was ready.`n$detail"
    }
    foreach ($log in @($outLog, $errLog)) {
      if (-not (Test-Path $log)) { continue }
      $text = Get-Content $log -Raw -ErrorAction SilentlyContinue
      if (-not $text) { continue }
      $match = [regex]::Match($text, 'https://[a-z0-9-]+\.trycloudflare\.com')
      if ($match.Success) { $url = $match.Value; break }
    }
    if ($url) { break }
  }

  if (-not $url) { Fail "Tunnel did not return a URL within 45 seconds. Check cloudflared.err.log." }

  $env:PUBLIC_BASE_URL = $url
  $feed = "https://blackdevil320-art.github.io/anime-library-v2/telegram-feed.html?bot=" + [uri]::EscapeDataString($url)
  $localFeed = "http://127.0.0.1:4173/telegram-feed.html?bot=" + [uri]::EscapeDataString($url)

  Set-Content -Path (Join-Path $here ".local-bot-url.txt") -Value $url -NoNewline

  Write-Host ""
  Write-Host "Bot URL:   $url" -ForegroundColor Green
  Write-Host "Live feed: $feed" -ForegroundColor Green
  Write-Host "Local feed (if static server runs on 4173): $localFeed" -ForegroundColor DarkGray
  Write-Host ""
  Write-Host "Press Ctrl+C to stop the bot and the tunnel." -ForegroundColor Yellow
  Write-Host ""

  node telegram-bot.mjs
}
finally {
  if ($tunnel -and -not $tunnel.HasExited) {
    Stop-Process -Id $tunnel.Id -Force -ErrorAction SilentlyContinue
  }
  Write-Host "Tunnel stopped." -ForegroundColor DarkGray
}
