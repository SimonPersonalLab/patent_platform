@echo off
setlocal EnableExtensions DisableDelayedExpansion
chcp 65001 >nul
pushd "%~dp0" || exit /b 1
call ".\tune-recommendations.cmd" --check
set "RESULT=%errorlevel%"
popd
pause
exit /b %RESULT%
