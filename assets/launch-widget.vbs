' Start PlanBoard through WMI so it does not inherit DSH's Windows job, and
' through wscript.exe (GUI subsystem) so no PowerShell or console window appears.
Option Explicit
Dim a, exe, root, smoke, logDir, fso, logFile, shell, cmd, workDir, wmi, proc, result, pid, flags
Set a = WScript.Arguments.Named
If Not a.Exists("exe") Or Not a.Exists("root") Then WScript.Quit 2
exe = a("exe")
root = a("root")
smoke = ""
If a.Exists("smoke") Then smoke = a("smoke")
flags = ""
If a.Exists("nosandbox") Then flags = " --no-sandbox"
Set fso = CreateObject("Scripting.FileSystemObject")
logDir = root
If Not fso.FolderExists(logDir) Then fso.CreateFolder logDir
logFile = logDir & "\widget-launch.log"
Function Q(ByVal value)
  Q = Chr(34) & Replace(value, Chr(34), Chr(92) & Chr(34)) & Chr(34)
End Function
On Error Resume Next
workDir = fso.GetParentFolderName(exe)
cmd = Q(exe) & " --data-root=" & Q(root)
If Len(smoke) > 0 Then cmd = cmd & " --smoke-dir=" & Q(smoke)
cmd = cmd & flags
Set shell = CreateObject("WScript.Shell")
Set wmi = GetObject("winmgmts:{impersonationLevel=impersonate}!\\.\root\cimv2")
Set proc = wmi.Get("Win32_Process")
result = proc.Create(cmd, workDir, Null, pid)
If Err.Number <> 0 Then
  AppendLog logFile, "wmi launcher error " & Err.Description & " cmd=" & cmd
  WScript.Quit 1
End If
If result <> 0 Then
  AppendLog logFile, "wmi launcher failed result=" & result & " cmd=" & cmd
  WScript.Quit 1
End If
AppendLog logFile, "wmi direct pid=" & pid & flags & " cmd=" & cmd
WScript.Quit 0

Sub AppendLog(ByVal file, ByVal text)
  Dim stream
  On Error Resume Next
  Set stream = fso.OpenTextFile(file, 8, True)
  If Err.Number = 0 Then
    stream.WriteLine Date & " " & Time & " " & text
    stream.Close
  End If
End Sub
