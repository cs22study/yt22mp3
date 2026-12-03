@echo off
chcp 65001 >nul
title 重啟 yt22mp3 本機背景服務
cd /d "%~dp0"
echo === 步驟 1/2：關閉舊的本機工作站 ===
call "%~dp0stop-local.bat" --nopause
powershell -NoProfile -Command "Start-Sleep -Seconds 1"
echo.
echo === 步驟 2/2：重新以無黑框背景模式啟動 ===
call "%~dp0start-local.bat" %*
