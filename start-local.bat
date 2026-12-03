@echo off
chcp 65001 >nul
title yt22mp3 轉檔APP - 本機背景服務啟動
cd /d "%~dp0"

if /i "%~1"=="--console" (
  for /f "delims=" %%P in ('powershell -NoProfile -Command "[Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User')"') do set "PATH=%%P;%PATH%"
  echo [除錯前景模式] 正在啟動 http://127.0.0.1:3456 ...
  start "" "http://127.0.0.1:3456"
  node local-app\server.js
  pause
  goto :eof
)

wscript.exe //nologo "%~dp0start-local-silent.vbs" %*

echo.
echo ============================================================
echo  yt22mp3 本機轉檔引擎已在「無黑框背景模式」啟動！
echo  本機網址 : http://127.0.0.1:3456
if exist "%~dp0local-app\.local-token" (
  for /f "usebackq delims=" %%T in ("%~dp0local-app\.local-token") do echo  配對Token: %%T
)
echo  紀錄檔   : local-app\logs\server-stdout.log
echo  關閉服務 : 雙擊 stop-local.bat
echo ============================================================
echo.
if /i "%~1"=="--nopause" goto :eof
echo 此視窗可安心關閉，背景服務會持續在背景運作（按任意鍵關閉此提示窗）。
pause >nul
