' Create the user's desktop shortcut without launching PowerShell.
Option Explicit
Dim a, shell, desktop, lnk, sc
Set a = WScript.Arguments
If a.Count < 4 Then WScript.Quit 2
Set shell = CreateObject("WScript.Shell")
desktop = shell.SpecialFolders("Desktop")
lnk = desktop & "\" & a(3) & ".lnk"
Set sc = shell.CreateShortcut(lnk)
sc.TargetPath = a(0)
    sc.Arguments = "--data-root=""" & a(1) & """"
sc.WorkingDirectory = a(2)
    sc.Description = "PlanBoard - goals, steps and next actions"
sc.IconLocation = a(0) & ",0"
sc.Save
WScript.Quit 0
