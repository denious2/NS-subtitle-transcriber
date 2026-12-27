@echo off
chcp 65001 >nul
cd /d "%~dp0"

set "PORT=3060"
if not "%~1"=="" set "PORT=%~1"

title NS Subtitle Transcriber Studio (Port %PORT%)
echo Starting NS Subtitle Transcriber Studio ...

node server.js --port %PORT% --open

if errorlevel 1 (
  echo.
  echo [ERROR] Server stopped with an error.
  pause
)
