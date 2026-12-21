# Launch the Plan Board widget through WMI's Win32_Process.Create.
# WMI runs the new process under WmiPrvSE, outside DSH's Windows job. A child
# that merely calls CreateProcess(..., DETACHED_PROCESS) still belongs to DSH's
# KILL_ON_JOB_CLOSE job and disappears when DSH closes.
param(
    [string]$Executable = '',
    [string]$DataRoot = '',
    [string]$SmokeDir = '',
    [switch]$NoSandbox,
    [switch]$Bootstrap
)

$ErrorActionPreference = 'Stop'
if (-not $Executable) { throw '-Executable is required' }

function Quote-Arg([string]$value) {
    # The paths this script receives are file-system paths and plain switches.
    # Always quote them so spaces and parentheses in a user profile are safe.
    if ($null -eq $value) { return '""' }
    return '"' + $value.Replace('"', '\"') + '"'
}

if ($Bootstrap) {
    # This branch is the short-lived process started by WmiPrvSE. It sets the
    # environment for the widget, starts it, and exits without waiting for it.
    $logDir = if ($DataRoot) { $DataRoot } else { Join-Path $env:USERPROFILE '.dsh\storages\dsh-plan-board' }
    $launchLog = Join-Path $logDir 'widget-launch.log'
    try {
        [System.IO.Directory]::CreateDirectory($logDir) | Out-Null
        if ($DataRoot) { $env:DSH_PLAN_BOARD_DATA_ROOT = $DataRoot }
        if ($SmokeDir) { $env:DSH_PLAN_BOARD_SMOKE_DIR = $SmokeDir }
        if (Test-Path Env:ELECTRON_RUN_AS_NODE) { Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue }
        $arguments = @()
        if ($NoSandbox) { $arguments += '--no-sandbox' }
        $bootstrapDir = [System.IO.Path]::GetDirectoryName($Executable)
        if ($arguments.Count -gt 0) {
            $started = Start-Process -FilePath $Executable -ArgumentList $arguments -WorkingDirectory $bootstrapDir -PassThru
        } else {
            $started = Start-Process -FilePath $Executable -WorkingDirectory $bootstrapDir -PassThru
        }
        Add-Content -LiteralPath $launchLog -Encoding UTF8 -Value "$(Get-Date -Format o) bootstrap started widget pid=$($started.Id) noSandbox=$NoSandbox"
    } catch {
        Add-Content -LiteralPath $launchLog -Encoding UTF8 -Value "$(Get-Date -Format o) bootstrap ERROR $($_.Exception.Message)"
        exit 1
    }
    exit 0
}

$executablePath = (Resolve-Path -LiteralPath $Executable).Path
$workDir = [System.IO.Path]::GetDirectoryName($executablePath)
$ps = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$arguments = @(
    '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden',
    '-ExecutionPolicy', 'Bypass', '-File', $PSCommandPath,
    '-Bootstrap', '-Executable', $executablePath
)
if ($DataRoot) { $arguments += @('-DataRoot', $DataRoot) }
if ($SmokeDir) { $arguments += @('-SmokeDir', $SmokeDir) }
if ($NoSandbox) { $arguments += '-NoSandbox' }

$commandLine = ((Quote-Arg $ps) + ' ' + (($arguments | ForEach-Object { Quote-Arg $_ }) -join ' '))
try {
    $result = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{
        CommandLine = $commandLine
        CurrentDirectory = $workDir
    }
    if ($result.ReturnValue -ne 0) {
        throw "Win32_Process.Create returned $($result.ReturnValue)"
    }
    [pscustomobject]@{ pid = [int]$result.ProcessId; returnValue = 0 } | ConvertTo-Json -Compress
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 1
}
