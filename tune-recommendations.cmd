@echo off
setlocal EnableExtensions DisableDelayedExpansion
chcp 65001 >nul
pushd "%~dp0" || exit /b 1
set "NODE_BIN=node.exe"
if exist "node.exe" set "NODE_BIN=%CD%\node.exe"
if exist "..\runtimes\node\node.exe" set "NODE_BIN=%CD%\..\runtimes\node\node.exe"
set "RESULT=1"
if not exist "tools\recommendation-eval\tune.cjs" goto missing
if not exist "src\modules\patent-search\server\recommendation-weights.ts" goto missing
"%NODE_BIN%" -e "process.exit(Number(process.versions.node.split('.')[0]) >= 24 ? 0 : 1)" >nul 2>&1
if errorlevel 1 goto runtime
if not "%~1"=="" goto args
"%NODE_BIN%" --no-warnings --experimental-transform-types "tools\recommendation-eval\tune.cjs" --interactive
set "RESULT=%errorlevel%"
goto finish
:args
"%NODE_BIN%" --no-warnings --experimental-transform-types "tools\recommendation-eval\tune.cjs" %*
set "RESULT=%errorlevel%"
goto finish
:missing
echo Missing source files. Extract the update into the project folder.
goto finish
:runtime
echo Node.js 24 or newer is required. Check the portable runtime.
:finish
popd
if "%~1"=="" pause
exit /b %RESULT%
