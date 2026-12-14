@echo off
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0Apply-PlatformConfig.ps1" -Mode Text
pause
