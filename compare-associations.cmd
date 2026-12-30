@echo off
setlocal EnableExtensions DisableDelayedExpansion
chcp 65001 >nul
pushd "%~dp0" || exit /b 1
set "NODE_BIN=node.exe"
if exist "..\runtimes\node\node.exe" set "NODE_BIN=%CD%\..\runtimes\node\node.exe"
if exist "node.exe" set "NODE_BIN=%CD%\node.exe"
set "TOOL=tools\recommendation-eval\association.cjs"
if exist "association-pg-kit\%TOOL%" set "TOOL=association-pg-kit\%TOOL%"
set "RESULT=1"
if not exist "%TOOL%" goto missing
for %%I in ("%TOOL%") do if not exist "%%~dpIassociation-schema.sql" goto missing
"%NODE_BIN%" -e "process.exit(Number(process.versions.node.split('.')[0]) >= 24 ? 0 : 1)" >nul 2>&1
if errorlevel 1 goto runtime
if not "%~1"=="" goto args
"%NODE_BIN%" --no-warnings --experimental-transform-types "%TOOL%" --interactive
set "RESULT=%errorlevel%"
goto finish
:args
"%NODE_BIN%" --no-warnings --experimental-transform-types "%TOOL%" %*
set "RESULT=%errorlevel%"
goto finish
:missing
echo Extract the whole kit into the app directory and keep the association-pg-kit folder.
goto finish
:runtime
echo Node.js 24 or newer is required.
:finish
popd
if "%~1"=="" pause
exit /b %RESULT%
