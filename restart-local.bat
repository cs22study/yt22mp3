@echo off
chcp 65001 >nul
title 重啟 yt22mp3 本機工作站
cd /d "%~dp0"
echo === 步驟 1/2：關閉舊的本機工作站 ===
call "%~dp0stop-local.bat" --nopause
timeout /t 1 /nobreak >nul
echo.
echo === 步驟 2/2：重新啟動本機工作站 ===
call "%~dp0start-local.bat"
