@echo off
chcp 65001 >nul
title 取消開機自動啟動 yt22mp3
cd /d "%~dp0"
powershell -NoProfile -Command ^
  "$lnk = Join-Path ([Environment]::GetFolderPath('Startup')) 'yt22mp3-local-spoke.lnk'; " ^
  "if (Test-Path $lnk) { Remove-Item $lnk -Force; Write-Host ('已移除開機自動啟動捷徑：' + $lnk) } else { Write-Host '尚未設定開機自動啟動。' }"
echo.
pause
