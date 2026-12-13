@echo off
rem Open osu! Reviewer on the Progress page (starts the app if it is not running).
cd /d "%~dp0"
start "" "%~dp0node_modules\electron\dist\electron.exe" "%~dp0." --open-hub
