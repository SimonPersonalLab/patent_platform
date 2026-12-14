@echo off
setlocal
cd /d "%~dp0"
title Patent Platform - Runtime Files Only
echo Building and packaging runtime files only.
echo Dependencies, Node and environment files will NOT be included.
where node >nul 2>nul
if errorlevel 1 (
  echo ERROR: Node.js was not found on this development computer.
  goto failed
)
python -c "import sys; sys.exit(0 if sys.version_info >= (3,11) else 1)" >nul 2>nul
if errorlevel 1 (
  echo ERROR: Python 3.11 or newer is required on this development computer.
  goto failed
)
if not exist "node_modules\next\dist\bin\next" (
  echo ERROR: Project build dependencies are missing. Install them before packaging.
  goto failed
)
set "PACK_OUTPUT=%~dp0output\runtime-packages"
if exist "F:\" set "PACK_OUTPUT=F:\"
if not "%~1"=="" set "PACK_OUTPUT=%~f1"
if not exist "%PACK_OUTPUT%" mkdir "%PACK_OUTPUT%"
if not exist "%PACK_OUTPUT%" goto failed
echo Output: %PACK_OUTPUT%
set "PATENT_PACKAGE_OUTPUT=%PACK_OUTPUT%"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\portable-runtime\package-windows.ps1" -Mode RuntimeUpdate
if errorlevel 1 goto failed
echo.
echo SUCCESS: Package and SHA-256 checksum are ready in the output directory.
echo Use this update with an existing deployment that has matching dependencies.
pause
exit /b 0
:failed
echo.
echo FAILED: No successful package was produced by this run. See the error above.
pause
exit /b 1
