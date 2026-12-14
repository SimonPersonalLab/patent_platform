@echo off
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\portable-runtime\package-windows.ps1" %*
set "PACK_EXIT=%ERRORLEVEL%"
if "%~1"=="" pause
exit /b %PACK_EXIT%
