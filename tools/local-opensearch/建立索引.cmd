@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
where node.exe >nul 2>nul
if errorlevel 1 (
  echo Node.js not found. Please install Node.js and retry.
  pause
  exit /b 1
)
node.exe "create-index.cjs"
set "TASK_RESULT=%errorlevel%"
pause
exit /b %TASK_RESULT%
