@echo off
setlocal
chcp 65001 >nul
title Weishu Multiplayer
cd /d "%~dp0"
"%~dp0runtime\node.exe" "%~dp0direct\start.js" --open
if errorlevel 1 pause
