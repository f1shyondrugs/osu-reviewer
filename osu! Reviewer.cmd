@echo off
rem osu! Reviewer oeffnen (Fortschritt, Maps, Replays). Startet den Trainer mit, falls er noch nicht laeuft.
cd /d "%~dp0"
start "" "%~dp0node_modules\electron\dist\electron.exe" "%~dp0." --open-hub
