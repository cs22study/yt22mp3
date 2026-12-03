@echo off
chcp 65001 >nul
title 關閉 yt22mp3 本機工作站
cd /d "%~dp0"
echo 正在檢查並關閉佔用 127.0.0.1:3456 的 Node.js 工作站...

powershell -NoProfile -Command ^
  "$conns = Get-NetTCPConnection -LocalPort 3456 -State Listen -ErrorAction SilentlyContinue; " ^
  "if (-not $conns) { Write-Host '目前沒有運行中的 yt22mp3 本機工作站 (Port 3456)。'; exit 0 } " ^
  "$pids = $conns | Select-Object -ExpandProperty OwningProcess -Unique; " ^
  "foreach ($p in $pids) { " ^
  "  $proc = Get-Process -Id $p -ErrorAction SilentlyContinue; " ^
  "  if ($proc -and $proc.ProcessName -eq 'node') { " ^
  "    Stop-Process -Id $p -Force; " ^
  "    Write-Host ('已安全關閉本機工作站 PID=' + $p); " ^
  "  } else { " ^
  "    Write-Host ('略過非 node 程序 PID=' + $p); " ^
  "  } " ^
  "}"

if /i "%~1"=="--nopause" goto :eof
echo.
pause
