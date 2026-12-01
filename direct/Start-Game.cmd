@echo off
setlocal
chcp 65001 >nul
title Weishu Multiplayer
cd /d "%~dp0"
if not defined PORT set "PORT=3001"
if exist "%~dp0install.mjs" (
  "%~dp0runtime\node.exe" "%~dp0install.mjs" %*
) else (
  "%~dp0runtime\node.exe" "%~dp0direct\start.js" --open %*
)
if errorlevel 1 pause
