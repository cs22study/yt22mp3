@echo off
chcp 65001 >nul
title 設定開機自動靜默啟動 yt22mp3
cd /d "%~dp0"
powershell -NoProfile -Command ^
  "$startup = [Environment]::GetFolderPath('Startup'); " ^
  "$lnk = Join-Path $startup 'yt22mp3-local-spoke.lnk'; " ^
  "$ws = New-Object -ComObject WScript.Shell; " ^
  "$sc = $ws.CreateShortcut($lnk); " ^
  "$sc.TargetPath = 'wscript.exe'; " ^
  "$sc.Arguments = '//nologo ""%~dp0start-local-silent.vbs"" /noopen'; " ^
  "$sc.WorkingDirectory = '%~dp0'; " ^
  "$sc.Description = 'yt22mp3 轉檔APP 本機無黑框背景服務'; " ^
  "$sc.Save(); " ^
  "Write-Host ('已建立開機自動靜默啟動捷徑：' + $lnk)"
echo.
pause
