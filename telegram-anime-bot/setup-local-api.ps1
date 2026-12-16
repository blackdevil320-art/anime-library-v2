# Copies a freshly built telegram-bot-api.exe (and the MinGW DLLs it needs)
# into .tools\telegram-bot-api\ so start-local.ps1 can launch the 2 GB server.
#
# Build first (MSYS2), then run:
#   powershell -ExecutionPolicy Bypass -File .\setup-local-api.ps1
#
# Override the build location with: $env:LOCAL_API_BUILD = "C:\path\to\build"

$ErrorActionPreference = "Stop"
$here = Split-Path -Parent $MyInvocation.MyCommand.Path

$build = if ($env:LOCAL_API_BUILD) {
  $env:LOCAL_API_BUILD
} else {
  "C:\Users\acer\dev\telegram-bot-api\build\telegram-bot-api.exe"
}

if (-not (Test-Path $build)) {
  Write-Host "Build not found at $build" -ForegroundColor Red
  Write-Host "Build it with CMake/Ninja under MSYS2 first (see DEPLOY.md, Option C)." -ForegroundColor Yellow
  exit 1
}

$target = Join-Path $here ".tools\telegram-bot-api"
New-Item -ItemType Directory -Force -Path $target | Out-Null
Copy-Item $build (Join-Path $target "telegram-bot-api.exe") -Force

$mingw = "C:\Users\acer\msys64\mingw64\bin"
$objdump = Join-Path $mingw "objdump.exe"
if ((Test-Path $objdump) -and (Test-Path $mingw)) {
  & $objdump -p $build | ForEach-Object {
    if ($_ -match 'DLL Name:\s*(\S+)') {
      $name = $Matches[1]
      $source = Join-Path $mingw $name
      if (Test-Path $source) {
        Copy-Item $source $target -Force
        Write-Host "Copied $name" -ForegroundColor DarkGray
      }
    }
  }
} else {
  Write-Host "objdump not found; the launcher will use C:\Users\acer\msys64\mingw64\bin on PATH." -ForegroundColor Yellow
}

Write-Host ""
Write-Host "Local Bot API server installed in $target" -ForegroundColor Green
Write-Host "Restart .\start-local.ps1 to switch to 2 GB uploads." -ForegroundColor Green
