@echo off
setlocal
set "project=%~1"
if not defined project set "project=%~dp0"
if "%~1"=="" if not exist "%project%\tools\portable-runtime\vectorize-ipc.cjs" set "project=%CD%"
if not exist "%project%\tools\portable-runtime\vectorize-ipc.cjs" (
    echo Project not found. Pass the updated project folder as the first argument.
    set "result=2"
    goto finish
)
pushd "%project%" || (
    echo Cannot open the project folder.
    set "result=2"
    goto finish
)
set "node=node.exe"
if exist "node.exe" set "node=%CD%\node.exe"
if exist "..\runtimes\node\node.exe" set "node=%CD%\..\runtimes\node\node.exe"
where "%node%" >nul 2>&1
if errorlevel 1 if not exist "%node%" (
    echo Node.js not found. Install Node.js 24 and try again.
    set "result=2"
    popd
    goto finish
)
"%node%" --experimental-transform-types "tools\portable-runtime\vectorize-ipc.cjs" %~2
set "result=%errorlevel%"
popd

:finish
echo(
echo Build exit code: %result%
pause
exit /b %result%
