<#
.SYNOPSIS
  Registers the "SolarAutopilot-Server" scheduled task: at logon (and every few minutes after, in
  case the supervisor itself died) it runs run-prod-supervised.ps1, which starts -StartScript
  when nothing serves the port and restarts it whenever it exits.

  WHICH LAUNCHER. -StartScript is the launcher production uses on this machine; -ProcessPattern
  is a -like pattern matching that server's node.exe command line, so the supervisor recognises a
  server that is still booting and never starts a second copy. Both are this machine's choice and
  are NOT guessed:
    * no -StartScript: the pinned launcher .probe\start-prod-pinned.cmd is used only if it exists
      (with its own pattern, *prod-pinned*server.ts*); if it does not, the installer refuses and
      says what to pass.
    * a -StartScript other than start-prod-pinned.cmd needs -ProcessPattern; without one the
      installer refuses (the pinned pattern would never match that server).
  For a launcher that runs `npm start` from the install folder (docs/OPERATIONS.md, section 3):
    -StartScript .probe\start-prod-live.cmd -ProcessPattern "*\SOLAR-Proj\node_modules\*backend/src/server.ts*"

.DESCRIPTION
  RUNS AS YOU, AT LOGON, ON YOUR DESKTOP - ON PURPOSE. Production runs with PORTAL_HEADLESS=false:
  the review window a human verifies and submits from, and every MFA/CAPTCHA pause, need a visible
  browser on this desktop. A task running as SYSTEM or "whether logged on or not" runs in an
  invisible session where none of that can be seen. So:
    * after a power cut the server comes back when the operator account LOGS ON. For it to come
      back with nobody at the desk, enable automatic sign-in for this account and set the BIOS to
      power on after AC loss (docs/OPERATIONS.md, section 2).
    * it never starts a second copy: if something already listens on -Port (for example the
      window you started by hand), the supervisor waits and takes over only when that exits.

  Safe to re-run: -Force replaces an existing task of the same name.
  Try it first with -WhatIf: it prints the full plan and registers nothing.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\ops\install-autostart.ps1 -WhatIf
  powershell -ExecutionPolicy Bypass -File scripts\ops\install-autostart.ps1
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
  [string]$TaskName = "SolarAutopilot-Server",
  [int]$Port = 4173,
  [string]$StartScript = "",
  [string]$ProcessPattern = "",
  [ValidateRange(1, 60)][int]$RepeatMinutes = 5,
  [ValidateRange(5, 600)][int]$PollSeconds = 30
)
$ErrorActionPreference = "Stop"
# Import-Module has no -WhatIf; clear the preference so auto-loading under -WhatIf prints no "New Alias" noise.
$savedWhatIf = $WhatIfPreference; $WhatIfPreference = $false
Import-Module ScheduledTasks, NetTCPIP -ErrorAction SilentlyContinue
Import-Module (Join-Path $PSScriptRoot "OpsTasks.psm1") -Force
$WhatIfPreference = $savedWhatIf

$repo = Get-OpsRepoRoot
$pinnedLauncher = Join-Path $repo ".probe\start-prod-pinned.cmd"
$pinnedPattern = "*prod-pinned*server.ts*"
if (-not $StartScript) {
  # Never guess a launcher (#558): the pinned one only if it is really there.
  if (-not (Test-Path $pinnedLauncher)) {
    throw ("No -StartScript given and the pinned launcher is not here ($pinnedLauncher). Pass the launcher production " +
      "uses and a pattern for its server, for example:  -StartScript .probe\start-prod-live.cmd -ProcessPattern " +
      "`"*\SOLAR-Proj\node_modules\*backend/src/server.ts*`"  (docs/OPERATIONS.md, section 3).")
  }
  $StartScript = $pinnedLauncher
}
$supervisor = Join-Path $PSScriptRoot "run-prod-supervised.ps1"
if (-not (Test-Path $StartScript)) { throw "Start script not found: $StartScript" }
if (-not (Test-Path $supervisor)) { throw "Supervisor not found: $supervisor" }
$StartScript = (Resolve-Path $StartScript).Path
if (-not $ProcessPattern) {
  if ((Split-Path $StartScript -Leaf) -ieq "start-prod-pinned.cmd") {
    $ProcessPattern = $pinnedPattern
  } else {
    throw ("-ProcessPattern is required with this start script ($StartScript): the supervisor matches it against " +
      "node.exe command lines to see a server that is still booting, and the pinned default ($pinnedPattern) would " +
      "never match this one, so it could start a second copy. List them with: Get-CimInstance Win32_Process " +
      "-Filter `"Name = 'node.exe'`" | Select-Object CommandLine")
  }
}

$user = Get-OpsUser
$argLine = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Minimized -File `"$supervisor`" -Port $Port -PollSeconds $PollSeconds -StartScript `"$StartScript`" -ProcessPattern `"$ProcessPattern`""
$action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument $argLine -WorkingDirectory $repo
$atLogon = New-ScheduledTaskTrigger -AtLogOn -User $user
# Re-launch the supervisor if it was killed; IgnoreNew makes this a no-op while it runs.
$again = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes $RepeatMinutes)
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) `
  -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
  -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
$task = New-ScheduledTask -Action $action -Trigger @($atLogon, $again) -Settings $settings -Principal $principal `
  -Description "Solar Autopilot production server. Starts $(Split-Path $StartScript -Leaf) when port $Port is free; restarts it when it exits; never a second copy. Installed by scripts\ops\install-autostart.ps1."

$notes = @(
  "port $Port, start script $StartScript",
  "a booting server is recognised by a node.exe command line like: $ProcessPattern",
  "log: $(Join-Path $repo 'data\logs\autostart.log')"
)
$listening = [bool](Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue)
if ($listening) { $notes += "port $Port is listening right now - the task will NOT start a second copy; it takes over when that server exits" }
if (Get-OpsTaskOrNull $TaskName) { $notes += "a task named '$TaskName' already exists and will be REPLACED" }
Show-OpsTaskPlan -TaskName $TaskName -Task $task -Notes $notes

if ($PSCmdlet.ShouldProcess("Task Scheduler ($user)", "Register scheduled task '$TaskName'")) {
  Register-ScheduledTask -TaskName $TaskName -InputObject $task -Force | Out-Null
  $check = Get-OpsTaskOrNull $TaskName
  if (-not $check) { throw "Registration reported success but '$TaskName' is not in Task Scheduler." }
  Write-Output "Registered '$TaskName' (state: $($check.State))."
  Write-Output "Verify:  Get-ScheduledTask -TaskName '$TaskName' | Get-ScheduledTaskInfo"
  Write-Output "Start now without logging off:  Start-ScheduledTask -TaskName '$TaskName'"
  Write-Output "Then:    Get-Content '$(Join-Path $repo 'data\logs\autostart.log')' -Tail 5"
} else {
  Write-Output "Nothing registered (-WhatIf)."
}
