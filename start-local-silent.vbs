Option Explicit
Dim shell, fso, appDir, logDir, psCmd, args, noOpen, i, netCheck
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")

appDir = fso.GetParentFolderName(WScript.ScriptFullName)
shell.CurrentDirectory = appDir
logDir = appDir & "\local-app\logs"
If Not fso.FolderExists(logDir) Then
  fso.CreateFolder(logDir)
End If

noOpen = False
For i = 0 To WScript.Arguments.Count - 1
  If LCase(WScript.Arguments(i)) = "/noopen" Or LCase(WScript.Arguments(i)) = "--noopen" Then
    noOpen = True
  End If
Next

netCheck = shell.Run("powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -Command ""if (Get-NetTCPConnection -LocalPort 3456 -State Listen -ErrorAction SilentlyContinue) { exit 1 } else { exit 0 }""", 0, True)

If netCheck = 0 Then
  psCmd = "powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -Command """ & _
    "$env:Path = [Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User') + ';' + $env:Path; " & _
    "$p = Start-Process -FilePath 'node' -ArgumentList 'local-app\server.js' -WorkingDirectory '" & Replace(appDir, "'", "''") & "' -WindowStyle Hidden -RedirectStandardOutput '" & Replace(logDir & "\server-stdout.log", "'", "''") & "' -RedirectStandardError '" & Replace(logDir & "\server-stderr.log", "'", "''") & "' -PassThru; " & _
    "for ($k=0; $k -lt 25; $k++) { Start-Sleep -Milliseconds 200; if (Get-NetTCPConnection -LocalPort 3456 -State Listen -ErrorAction SilentlyContinue) { break } }"""
  shell.Run psCmd, 0, True
End If

If Not noOpen Then
  shell.Run "http://127.0.0.1:3456", 1, False
End If
