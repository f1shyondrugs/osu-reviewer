@echo off
rem Start osu! Reviewer (live, progress, maps, replays). Quit: close the window or tray -> Quit.
cd /d "%~dp0"
if not exist "%~dp0node_modules\electron\dist\electron.exe" (
  echo Electron is missing - run "npm install" in this folder first.
  pause
  exit /b 1
)
start "" "%~dp0node_modules\electron\dist\electron.exe" "%~dp0."
