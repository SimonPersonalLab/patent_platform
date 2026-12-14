@echo off
chcp 65001 >nul
set "TASK_NODE=%~dp0..\runtimes\node\node.exe"
if not exist "%TASK_NODE%" (
  echo Place this folder beside app and runtimes.
  pause
  exit /b 1
)
"%TASK_NODE%" "%~dp0analyze.cjs"
set "result=%errorlevel%"
pause
exit /b %result%
