# Downloads the latest tosu (https://github.com/tosuapp/tosu) for Windows into .\tosu and writes a quiet
# tosu.env (no browser dashboard on start, 150 ms poll rate). Usage (from the repository folder):
#   powershell -ExecutionPolicy Bypass -File tools\setup-tosu.ps1
param([string]$Dest = (Join-Path (Split-Path -Parent $PSScriptRoot) 'tosu'))
$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$rel = Invoke-RestMethod -Uri 'https://api.github.com/repos/tosuapp/tosu/releases/latest' -Headers @{ 'User-Agent' = 'osu-reviewer' }
$asset = $rel.assets | Where-Object { $_.name -like 'tosu-windows-*.zip' } | Select-Object -First 1
if (-not $asset) { throw 'No Windows build found in the latest tosu release.' }
"tosu $($rel.tag_name): $($asset.name)"

$zip = Join-Path $env:TEMP $asset.name
Invoke-WebRequest -Uri $asset.browser_download_url -OutFile $zip -UseBasicParsing
if ($asset.digest -and $asset.digest.StartsWith('sha256:')) {
  $want = $asset.digest.Substring(7).ToLower()
  $got = (Get-FileHash $zip -Algorithm SHA256).Hash.ToLower()
  if ($got -ne $want) { Remove-Item $zip -Force; throw "SHA-256 mismatch ($got)" }
  'SHA-256 ok'
}
New-Item -ItemType Directory $Dest -Force | Out-Null
Expand-Archive -Path $zip -DestinationPath $Dest -Force
Remove-Item $zip -Force

$envFile = Join-Path $Dest 'tosu.env'
if (-not (Test-Path $envFile)) {
  @(
    'DEBUG_LOG=false', 'ENABLE_AUTOUPDATE=true', 'OPEN_DASHBOARD_ON_STARTUP=false', 'CALCULATE_PP=true',
    'ENABLE_KEY_OVERLAY=true', 'ENABLE_INGAME_OVERLAY=false', 'POLL_RATE=150', 'PRECISE_DATA_POLL_RATE=10',
    'SERVER_IP=127.0.0.1', 'SERVER_PORT=24050', 'ALLOWED_IPS=127.0.0.1,localhost,absolute', 'STATIC_FOLDER_PATH=./static'
  ) | Set-Content -Path $envFile -Encoding ascii
  'tosu.env written'
}
if (Test-Path (Join-Path $Dest 'tosu.exe')) { "ready: $(Join-Path $Dest 'tosu.exe')" } else { throw 'tosu.exe missing after extraction' }
