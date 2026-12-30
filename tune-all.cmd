@echo off
setlocal EnableExtensions DisableDelayedExpansion
chcp 65001 >nul
pushd "%~dp0" || exit /b 1
echo Starting RUN + FLOW with keyword and IPC weight tuning.
echo Selected patent titles, abstracts, features and terms go to configured model services. Charges may apply.
echo This tool only produces reports and will not activate weights.
call compare-associations.cmd --all --open-report %*
set "RESULT=%errorlevel%"
if not "%RESULT%"=="0" pause
popd
exit /b %RESULT%
