@echo off
rem osu! Trainer starten (Fenster, Overlay, Replay-Analyse). Beenden ueber das Tray-Symbol.
cd /d "%~dp0"
if not exist "%~dp0node_modules\electron\dist\electron.exe" (
  echo Electron fehlt - bitte zuerst "npm install" im Ordner ausfuehren.
  pause
  exit /b 1
)
start "" "%~dp0node_modules\electron\dist\electron.exe" "%~dp0."
