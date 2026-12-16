# Runs the Telegram bot on this PC in polling mode and exposes it with a
# Cloudflare quick tunnel. The tunnel URL changes every time you restart.
#
# Usage (from this folder):
#   powershell -ExecutionPolicy Bypass -File .\start-local.ps1
#
# The bot token and owner ID can be added in the browser at /admin. They are
# saved in data\settings.json (gitignored), never in the static website.
#
# Requirements:
#   - .tools\cloudflared.exe exists

$ErrorActionPreference = "Stop"
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $here

function Fail($message) {
  Write-Host ""
  Write-Host $message -ForegroundColor Red
  exit 1
}

# 1. Warn (but do not stop) when Telegram is not configured yet.
$envFile = Join-Path $here ".env"
if (-not (Test-Path $envFile)) {
  Write-Host "No .env found. Using defaults (polling mode, port 10000)." -ForegroundColor DarkGray
}

$tokenLine = $null
if (Test-Path $envFile) {
  $tokenLine = Get-Content $envFile | Where-Object { $_ -match '^\s*TELEGRAM_BOT_TOKEN\s*=' } | Select-Object -First 1
}
$token = ""
if ($tokenLine) { $token = (($tokenLine -split '=', 2)[1]).Trim().Trim('"').Trim("'") }
if (-not $token -and -not (Test-Path (Join-Path $here "data\settings.json"))) {
  Write-Host "Telegram is not configured yet. Finish setup in the admin dashboard." -ForegroundColor Yellow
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
# HTTP/2 over TCP is slower to start than QUIC but survives networks that
# silently drop UDP. Override with TUNNEL_PROTOCOL=quic if you prefer.
$tunnelProtocol = if ($env:TUNNEL_PROTOCOL) { $env:TUNNEL_PROTOCOL } else { "http2" }
$tunnel = Start-Process -FilePath $cloudflared `
  -ArgumentList @("tunnel", "--url", "http://127.0.0.1:10000", "--no-autoupdate", "--protocol", $tunnelProtocol) `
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
  $adminUrl = "$url/admin"

  Set-Content -Path (Join-Path $here ".local-bot-url.txt") -Value $url -NoNewline

  # Some home/office DNS filters reject the quick-tunnel hostname even though it
  # resolves on public DNS. Warn instead of leaving a confusing dead link.
  try {
    Resolve-DnsName -Name ([uri]$url).Host -Type A -ErrorAction Stop | Out-Null
  } catch {
    Write-Host ""
    Write-Host "Note: this PC's DNS could not resolve the tunnel hostname." -ForegroundColor Yellow
    Write-Host "Public visitors are unaffected. To open it from this PC, set DNS to" -ForegroundColor Yellow
    Write-Host "1.1.1.1 (or enable secure DNS in the browser), or use the local Admin URL." -ForegroundColor Yellow
  }

  # 4. Prefer the local Bot API server when API ID/hash are saved. It raises
  # Telegram's 20 MB file limit to 2 GB for uploads and downloads.
  $localApiExe = Join-Path $here ".tools\telegram-bot-api\telegram-bot-api.exe"
  $localApiProcess = $null
  $localApiRoot = ""
  $settingsPath = Join-Path $here "data\settings.json"
  $apiId = ""
  $apiHash = ""
  $botToken = $token
  if (Test-Path $settingsPath) {
    try {
      $settings = Get-Content $settingsPath -Raw | ConvertFrom-Json
      $apiId = [string]$settings.telegramApiId
      $apiHash = [string]$settings.telegramApiHash
      if ($settings.telegramBotToken) { $botToken = [string]$settings.telegramBotToken }
    } catch {
      Write-Host "Could not read data\settings.json: $($_.Exception.Message)" -ForegroundColor Yellow
    }
  }

  if ($apiId -and $apiHash -and $botToken -and (Test-Path $localApiExe)) {
    $mingwBin = "C:\Users\acer\msys64\mingw64\bin"
    if (Test-Path $mingwBin) { $env:PATH = "$mingwBin;$env:PATH" }

    $localPort = 8081
    $localApiRoot = "http://127.0.0.1:$localPort"
    $localReady = $false

    try {
      $probe = Invoke-RestMethod -Uri "$localApiRoot/bot$botToken/getMe" -TimeoutSec 3
      if ($probe.ok) { $localReady = $true }
    } catch {
      # not running yet
    }

    if (-not $localReady) {
      $portBusy = Get-NetTCPConnection -LocalPort $localPort -State Listen -ErrorAction SilentlyContinue
      if ($portBusy) {
        Write-Host "Port $localPort is busy but is not the bot API server; using the cloud Bot API." -ForegroundColor Yellow
        $localApiRoot = ""
      } else {
        $marker = Join-Path $here "data\local-api-mode.txt"
        if (-not (Test-Path $marker)) {
          try {
            Invoke-RestMethod -Method Post -Uri "https://api.telegram.org/bot$botToken/logOut" -TimeoutSec 15 | Out-Null
            Write-Host "Logged the bot out of the cloud Bot API." -ForegroundColor DarkGray
          } catch {
            Write-Host "Cloud logOut skipped: $($_.Exception.Message)" -ForegroundColor DarkGray
          }
        }

        $localDir = Join-Path $here "data\telegram-bot-api"
        New-Item -ItemType Directory -Force -Path $localDir | Out-Null
        $localOut = Join-Path $here "local-api.out.log"
        $localErr = Join-Path $here "local-api.err.log"
        Remove-Item $localOut, $localErr -Force -ErrorAction SilentlyContinue

        Write-Host "Starting local Bot API server (2 GB mode)..." -ForegroundColor Cyan
        $localApiProcess = Start-Process -FilePath $localApiExe `
          -ArgumentList @(
            "--api-id", $apiId,
            "--api-hash", $apiHash,
            "--http-port", "$localPort",
            "--local",
            "--dir", "`"$localDir`""
          ) `
          -RedirectStandardOutput $localOut -RedirectStandardError $localErr `
          -WindowStyle Hidden -PassThru

        for ($i = 0; $i -lt 120; $i++) {
          Start-Sleep -Milliseconds 500
          if ($localApiProcess.HasExited) { break }
          try {
            $probe = Invoke-RestMethod -Uri "$localApiRoot/bot$botToken/getMe" -TimeoutSec 2
            if ($probe.ok) { $localReady = $true; break }
          } catch {
            # still starting
          }
        }

        if ($localReady) {
          New-Item -ItemType Directory -Force -Path (Split-Path -Parent $marker) | Out-Null
          Set-Content -Path $marker -Value (Get-Date -Format o)
        } else {
          Write-Host "Local Bot API server did not become ready; falling back to the cloud Bot API." -ForegroundColor Yellow
          if ($localApiProcess -and -not $localApiProcess.HasExited) {
            Stop-Process -Id $localApiProcess.Id -Force -ErrorAction SilentlyContinue
          }
          $localApiProcess = $null
          $localApiRoot = ""
        }
      }
    }

    if ($localReady) {
      $env:TELEGRAM_API_ROOT = $localApiRoot
      $env:MAX_FILE_BYTES = "2097152000"
      Write-Host "Local Bot API: $localApiRoot (uploads/downloads up to 2 GB)" -ForegroundColor Green
    }
  } else {
    Write-Host "Local Bot API server not installed; using the cloud Bot API (20 MB files)." -ForegroundColor DarkGray
  }

  Write-Host ""
  Write-Host "Bot URL:    $url" -ForegroundColor Green
  Write-Host "Admin:      $adminUrl" -ForegroundColor Green
  Write-Host "Local Admin: http://127.0.0.1:10000/admin" -ForegroundColor DarkGray
  Write-Host "Live feed:  $feed" -ForegroundColor Green
  Write-Host "Local feed (if static server runs on 4173): $localFeed" -ForegroundColor DarkGray
  Write-Host ""
  Write-Host "Press Ctrl+C to stop the bot and the tunnel." -ForegroundColor Yellow
  Write-Host ""

  # Exit code 42 means "settings saved, restart me". The tunnel stays up, so the
  # public URL does not change while the bot restarts.
  while ($true) {
    node telegram-bot.mjs
    if ($LASTEXITCODE -eq 42) {
      Write-Host "Settings saved. Restarting the bot..." -ForegroundColor Cyan
      Start-Sleep -Seconds 1
      continue
    }
    break
  }
}
finally {
  if ($localApiProcess -and -not $localApiProcess.HasExited) {
    Stop-Process -Id $localApiProcess.Id -Force -ErrorAction SilentlyContinue
  }
  if ($tunnel -and -not $tunnel.HasExited) {
    Stop-Process -Id $tunnel.Id -Force -ErrorAction SilentlyContinue
  }
  Write-Host "Tunnel stopped." -ForegroundColor DarkGray
}
