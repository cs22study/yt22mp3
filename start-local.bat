@echo off
chcp 65001 >nul
title yt22mp3 轉檔APP - 本機 Spoke 工作站
cd /d "%~dp0"

for /f "delims=" %%P in ('powershell -NoProfile -Command "[Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User')"') do set "PATH=%%P;%PATH%"

powershell -NoProfile -Command "if (Get-NetTCPConnection -LocalPort 3456 -State Listen -ErrorAction SilentlyContinue) { exit 1 } else { exit 0 }"
if errorlevel 1 (
  echo 偵測到本機工作站已在執行中 (http://127.0.0.1:3456^)。
  echo 若需重新載入設定或剛安裝完工具，請改用 restart-local.bat。
  start "" "http://127.0.0.1:3456"
  pause
  goto :eof
)

echo 正在啟動 yt22mp3 本機轉檔工作站 (http://127.0.0.1:3456)...
echo 若瀏覽器未自動開啟，請手動前往 http://127.0.0.1:3456
echo 請勿關閉此視窗，關閉視窗將停止本機轉檔服務（或可雙擊 stop-local.bat 關閉）。
echo.
start "" "http://127.0.0.1:3456"
node local-app\server.js
pause
