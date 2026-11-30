@echo off
setlocal
chcp 65001 >nul
title Weishu Steam Multiplayer Test
cd /d "%~dp0"
"%~dp0runtime\node.exe" "%~dp0steam\portable.js"
if errorlevel 1 pause
