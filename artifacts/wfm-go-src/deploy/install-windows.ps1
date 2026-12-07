# Локальная установка WFM by TSV на Windows.
# Запуск: powershell -ExecutionPolicy Bypass -File .\deploy\install-windows.ps1
$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

Write-Host ""
Write-Host "WFM by TSV — локальная установка"
Write-Host "Поддержка: https://t.me/v_tsvw"
Write-Host ""

$Port = Read-Host "Порт для WFM [9091]"
if ([string]::IsNullOrWhiteSpace($Port)) { $Port = "9091" }
if ($Port -notmatch '^\d+$' -or [int]$Port -lt 1 -or [int]$Port -gt 65535) {
  throw "Некорректный порт"
}

$UserName = Read-Host "Логин администратора [admin]"
if ([string]::IsNullOrWhiteSpace($UserName)) { $UserName = "admin" }
$Pass = Read-Host "Пароль администратора" -AsSecureString
$PassPlain = [Runtime.InteropServices.Marshal]::PtrToStringAuto(
  [Runtime.InteropServices.Marshal]::SecureStringToBSTR($Pass))
if ([string]::IsNullOrWhiteSpace($PassPlain)) { throw "Пароль не может быть пустым" }

function Ensure-Go {
  $go = Get-Command go -ErrorAction SilentlyContinue
  if ($go) { return $go.Source }
  $dest = Join-Path $env:LOCALAPPDATA "wfm-go"
  $bin = Join-Path $dest "go\bin\go.exe"
  if (Test-Path $bin) { return $bin }
  Write-Host "Скачиваю Go..."
  New-Item -ItemType Directory -Force -Path $dest | Out-Null
  $zip = Join-Path $dest "go.zip"
  $arch = if ($env:PROCESSOR_ARCHITECTURE -eq "ARM64") { "arm64" } else { "amd64" }
  Invoke-WebRequest -Uri "https://go.dev/dl/go1.22.10.windows-$arch.zip" -OutFile $zip
  Expand-Archive -Path $zip -DestinationPath $dest -Force
  return $bin
}

$goExe = Ensure-Go
$env:Path = "$(Split-Path $goExe);$env:Path"
Write-Host "Сборка..."
& $goExe build -o (Join-Path $Root "wfm.exe") .
if ($LASTEXITCODE -ne 0) { throw "Сборка не удалась" }

$Data = Join-Path $env:USERPROFILE ".wfm"
New-Item -ItemType Directory -Force -Path $Data | Out-Null
$env:WFM_DATA = $Data
$env:WFM_PORT = $Port
$env:WFM_USER = $UserName
$env:WFM_PASS = $PassPlain

$exe = Join-Path $Root "wfm.exe"
$open = "http://127.0.0.1:${Port}"

$shortcut = Join-Path ([Environment]::GetFolderPath("Desktop")) "WFM by TSV.url"
@"
[InternetShortcut]
URL=$open
"@ | Set-Content -Path $shortcut -Encoding ASCII

try {
  New-NetFirewallRule -DisplayName "WFM $Port" -Direction Inbound -Protocol TCP -LocalPort $Port -Action Allow -ErrorAction Stop | Out-Null
  Write-Host "Правило брандмауэра для порта $Port создано."
} catch {
  Write-Host "Брандмауэр не изменён (нужны права администратора). С этого компьютера сайт всё равно откроется."
}

$ips = Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
  Where-Object { $_.IPAddress -notlike "127.*" -and $_.PrefixOrigin -ne "WellKnown" } |
  Select-Object -ExpandProperty IPAddress

Write-Host ""
Write-Host "Сайт можно открыть так:"
Write-Host "  1) Этот компьютер:     $open"
Write-Host "  2) Этот компьютер:     http://localhost:${Port}"
if ($ips) {
  foreach ($ip in $ips) {
    Write-Host "  3) Другие в вашей сети: http://${ip}:${Port}"
  }
} else {
  Write-Host "  3) Другие в вашей сети: http://IP-этого-ПК:${Port}"
}
Write-Host "  4) Ярлык на рабочем столе: WFM by TSV"
Write-Host ""
Write-Host "Окно ниже должно оставаться открытым. Закрытие остановит WFM."
Write-Host "Логин: $UserName"
& $exe
