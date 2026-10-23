# qqbot-watchdog.ps1 — keep the DSH QQ bridge host alive.
#
# It answers one question every cycle: "is a `--profile qqbot` node process
# running?" If not, it starts one in a detached hidden window and appends the
# fact to a log. It does NOT touch NapCat or QQ: those are separate programs,
# and the bridge's own napcat.autoRestart handles a QQ logout.
#
# Design notes that matter:
#  - Detached start (Start-Process) so DSH is NOT a child of this script's
#    console; closing a window must not take the bot down.
#  - A lock file plus a coarse "too soon after the last start" check prevents
#    a crash-loop from spawning hundreds of processes.
#  - All decisions are logged; nothing is silent.
#
# Usage:
#   powershell -NoProfile -ExecutionPolicy Bypass -File qqbot-watchdog.ps1            # one cycle
#   powershell -NoProfile -ExecutionPolicy Bypass -File qqbot-watchdog.ps1 -Loop      # run forever
[CmdletBinding()]
param(
  [switch]$Loop,
  [int]$IntervalSeconds = 30,
  [int]$MinRestartGapSeconds = 20,
  [string]$LogPath = "$env:USERPROFILE\.dsh\qqbot-watchdog.log",
  [string]$DshBin = 'C:\Users\<you>\AppData\Roaming\npm\node_modules\@deepseek-ai\dsh\lib\bin.js',
  [string]$ProfileDir = "$env:USERPROFILE\.dsh\profiles\qqbot",
  [string]$NodeExe = 'node',
  # Every N cycles, verify the deployed plugin still is the local fork. An
  # `npm install` in the profile would otherwise silently replace it with the
  # registry build and the fork's @-gate / private-open behaviour would vanish.
  # Set to 0 to disable.
  [int]$DriftCheckEveryCycles = 10,
  [string]$DeployScript = 'D:\ds workpart\deploy-qq-bridge.ps1'
)

$ErrorActionPreference = 'Continue'
$lockPath = "$env:USERPROFILE\.dsh\.qqbot-watchdog.lock"

function Write-Log([string]$Message) {
  $line = '{0} {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Message
  $dir = Split-Path -Parent $LogPath
  if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
  Add-Content -Path $LogPath -Value $line -Encoding UTF8
  Write-Output $line
}

function Get-BridgeProcess {
  # Match on the actual command line of every node process.
  Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -match '--profile\s+qqbot' }
}

function Start-Bridge {
  if (-not (Test-Path $DshBin)) { Write-Log "FATAL cannot find dsh bin: $DshBin"; return $false }
  if (-not (Test-Path $ProfileDir)) { Write-Log "FATAL cannot find profile dir: $ProfileDir"; return $false }

  # Crash-loop guard: refuse if we restarted very recently.
  if (Test-Path $lockPath) {
    $last = Get-Content $lockPath -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($last) {
      try {
        $age = (Get-Date) - [datetime]$last
        if ($age.TotalSeconds -lt $MinRestartGapSeconds) {
          Write-Log ("SKIP restart, last start was {0:N0}s ago (gap guard {1}s)" -f $age.TotalSeconds, $MinRestartGapSeconds)
          return $false
        }
      } catch { }
    }
  }

  Write-Log 'STARTING dsh --profile qqbot (detached, hidden)'
  (Get-Date -Format 'o') | Set-Content -Path $lockPath -Encoding UTF8

  try {
    Start-Process -FilePath $NodeExe `
      -ArgumentList @($DshBin, '--profile', 'qqbot') `
      -WorkingDirectory $ProfileDir `
      -WindowStyle Hidden `
      -RedirectStandardError "$env:USERPROFILE\.dsh\qqbot-host.err.log" `
      -RedirectStandardOutput "$env:USERPROFILE\.dsh\qqbot-host.out.log" `
      -ErrorAction Stop
    Start-Sleep -Seconds 3
    $p = Get-BridgeProcess
    if ($p) { Write-Log ("STARTED ok, pid={0}" -f ($p.ProcessId -join ',')) }
    else { Write-Log 'STARTED but no qqbot process visible yet (will re-check next cycle)' }
    return $true
  } catch {
    Write-Log ("START FAILED: {0}" -f $_.Exception.Message)
    return $false
  }
}

function Invoke-BridgeDriftCheck {
  if ($DriftCheckEveryCycles -le 0) { return }
  if (-not (Test-Path $DeployScript)) { return }
  try {
    # -Quiet: only the one `BRIDGE <STATE> ...` line is emitted.
    # -Restart: repairs are idle-gated; a killed host is picked up next cycle.
    $state = & $DeployScript -Quiet -Restart
    $text = ($state | Where-Object { $_ -like 'BRIDGE *' } | Select-Object -Last 1)
    if ($text) { Write-Log ("bridge check: {0}" -f $text) }
  } catch {
    Write-Log ("bridge check failed: {0}" -f $_.Exception.Message)
  }
}

function Invoke-Cycle {
  $script:cycle += 1
  $p = Get-BridgeProcess
  if ($p) {
    $pids = ($p.ProcessId -join ',')
    if ($Loop) { Write-Verbose "alive pid=$pids" } else { Write-Log "ALIVE pid=$pids" }
  } else {
    Write-Log 'DOWN — no --profile qqbot process found'
    [void](Start-Bridge)
  }
  if ($DriftCheckEveryCycles -gt 0 -and (($script:cycle % $DriftCheckEveryCycles) -eq 1)) {
    Invoke-BridgeDriftCheck
  }
}

if ($Loop) {
  Write-Log ("watchdog loop started (interval {0}s)" -f $IntervalSeconds)
  $script:cycle = 0
  while ($true) {
    try { Invoke-Cycle } catch { Write-Log ("cycle error: {0}" -f $_.Exception.Message) }
    Start-Sleep -Seconds $IntervalSeconds
  }
}
else {
  Invoke-Cycle
}
