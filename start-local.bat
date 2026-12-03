@echo off
chcp 65001 >nul
title yt22mp3 轉檔APP - 本機 Spoke 工作站
cd /d "%~dp0"
echo 正在啟動 yt22mp3 本機轉檔工作站 (http://127.0.0.1:3456)...
echo 若瀏覽器未自動開啟，請手動前往 http://127.0.0.1:3456
echo 請勿關閉此視窗，關閉視窗將停止本機轉檔服務。
echo.
start "" "http://127.0.0.1:3456"
node local-app\server.js
pause
