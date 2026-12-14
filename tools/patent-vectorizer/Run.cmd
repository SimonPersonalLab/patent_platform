@echo off
setlocal
cd /d "%~dp0"
set "TASK_NODE=%~dp0..\..\runtimes\node\node.exe"
if exist "%TASK_NODE%" goto ready
where node.exe >nul 2>nul
if errorlevel 1 (
 echo Node runtime not found. Keep this tool under PatentPlatform\tools\patent-vectorizer.
 pause
 exit /b 1
)
set "TASK_NODE=node.exe"
:ready
if not exist "%~dp0config.json" copy /y "%~dp0config.example.json" "%~dp0config.json" >nul
"%TASK_NODE%" "%~dp0vectorizer.cjs" %*
set "TASK_RESULT=%errorlevel%"
pause
exit /b %TASK_RESULT%