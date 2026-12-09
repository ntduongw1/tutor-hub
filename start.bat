@echo off
chcp 65001 >nul
cd /d "%~dp0"
start /b "" cmd /c "ping -n 2 127.0.0.1 >nul & start "" http://127.0.0.1:4310"
node server.mjs
