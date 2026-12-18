# qqbot-watchdog.ps1 鈥?keep the DSH QQ bridge host alive.
#
# v3 (2026-12-11) 鈥?after two live kill tests showed two distinct failure modes:
#   * v1 could stall minutes inside Get-CimInstance while the task stayed
#     "Running", so every later trigger was refused (0x800710E0).
#   * v2 started the host with Start-Process <node> directly. The process came
#     up but never connected to OneBot (empty stdout, no ws) 鈥?a zombie that
#     passed the old "process exists" probe. Launching through the LuweiHost
#     scheduled task (cmd + log redirect, interactive session) is the path that
#     actually works, so that is what the watchdog now triggers.
#
# Health is now "alive AND bridged": a host pid only counts as healthy when it
# holds an established TCP connection to the OneBot port (3001). A live-but-
# unbridged host older than ZombieGraceSeconds strikes; two strikes restart it.
#
# Usage:
#   powershell -NoProfile -ExecutionPolicy Bypass -File qqbot-watchdog.ps1            # one cycle
#   powershell -NoProfile -ExecutionPolicy Bypass -File qqbot-watchdog.ps1 -Loop      # run forever
[CmdletBinding()]
param(
  [switch]$Loop,
  [int]$IntervalSeconds = 30,
  [int]$MinRestartGapSeconds = 120,
  [int]$ProbeTimeoutSeconds = 15,
  [int]$MaxConsecutiveProbeTimeouts = 2,
  [int]$ZombieGraceSeconds = 120,
  [int]$ZombieStrikesToRestart = 2,
  [int]$OneBotPort = 3001,
  [string]$HostTaskName = 'LuweiHost',
  [string]$LogPath = "$env:USERPROFILE\.dsh\qqbot-watchdog.log",
  [int]$DriftCheckEveryCycles = 10,
  [string]$DeployScript = 'C:\luwei\work\deploy-qq-bridge.ps1',
  # v4 (2026-12-17): also keep LLBot (OneBot) alive. LLBot is healthy only when
  # LuckyLillia.exe is running, QQ.exe is visible, and the OneBot port listens.
  [string]$LLBotTaskName = 'LuweiLLBot',
  [string]$LLBotProcessName = 'LuckyLillia',
  [int]$LLBotStartGapSeconds = 600,
  [int]$LLBotWaitSeconds = 20,
  # Deprecated: v1/v2 took -NodeExe, and the LuweiWatchdog task arguments still
  # carry it. Accepted and ignored here so a stale launcher argument cannot turn
  # every cycle into a parameter-binding failure (which is exactly how v3 was
  # silently dead for six minutes during rollout).
  [string]$NodeExe = ''
)

$ErrorActionPreference = 'Continue'
$lockPath = "$env:USERPROFILE\.dsh\.qqbot-watchdog.lock"
$timeoutCounterPath = "$env:USERPROFILE\.dsh\.qqbot-probe-timeouts"
$strikePath = "$env:USERPROFILE\.dsh\.qqbot-zombie-strikes"
$probePath = Join-Path $env:TEMP 'qqbot-probe.ps1'
$llbotLockPath = "$env:USERPROFILE\.dsh\.llbot-watchdog.lock"
$llbotStatePath = "$env:USERPROFILE\.dsh\.llbot-watchdog-state"

function Write-Log([string]$Message) {
  $line = '{0} {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Message
  $dir = Split-Path -Parent $LogPath
  if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
  Add-Content -Path $LogPath -Value $line -Encoding UTF8
  Write-Output $line
}

# Probe runs in a killable child process: prints "pid,connected" per host.
# connected=1 means that pid holds an established connection to the OneBot port.
$probeSource = @"
`$ErrorActionPreference = 'SilentlyContinue'
`$hosts = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
  Where-Object { `$_.CommandLine -match '--profile\s+qqbot' })
if (`$hosts.Count -eq 0) { return }
`$conn = @(Get-NetTCPConnection -RemotePort $OneBotPort -State Established -ErrorAction SilentlyContinue |
  ForEach-Object { `$_.OwningProcess })
foreach (`$h in `$hosts) {
  `$flag = if (`$conn -contains `$h.ProcessId) { 1 } else { 0 }
  "`$(`$h.ProcessId),`$flag"
}
"@

function Initialize-Probe {
  $current = ''
  if (Test-Path $probePath) { $current = Get-Content $probePath -Raw -ErrorAction SilentlyContinue }
  $want = $probeSource
  if (-not $current -or $current.Trim() -ne $want.Trim()) {
    Set-Content -Path $probePath -Value $want -Encoding UTF8
  }
}

function Get-BridgeProbe {
  # State: ALIVE | NONE | TIMEOUT ; Entries: @{Pid=..; Connected=$true/$false}
  $outFile = Join-Path $env:TEMP ("qqbot-probe-out-$PID.txt")
  try {
    $p = Start-Process -FilePath 'powershell.exe' `
      -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $probePath) `
      -RedirectStandardOutput $outFile -WindowStyle Hidden -PassThru -ErrorAction Stop
    $finished = $p.WaitForExit($ProbeTimeoutSeconds * 1000)
    if (-not $finished) {
      try { $p.Kill() } catch { }
      return [pscustomobject]@{ State = 'TIMEOUT'; Entries = @() }
    }
    $entries = @()
    if (Test-Path $outFile) {
      foreach ($line in (Get-Content $outFile -ErrorAction SilentlyContinue)) {
        if ($line -match '^\s*(\d+)\s*,\s*([01])\s*$') {
          $entries += [pscustomobject]@{ Pid = [int]$Matches[1]; Connected = ($Matches[2] -eq '1') }
        }
      }
    }
    if ($entries.Count -gt 0) { return [pscustomobject]@{ State = 'ALIVE'; Entries = $entries } }
    return [pscustomobject]@{ State = 'NONE'; Entries = @() }
  } catch {
    Write-Log ("probe error: {0}" -f $_.Exception.Message)
    return [pscustomobject]@{ State = 'TIMEOUT'; Entries = @() }
  } finally {
    Remove-Item $outFile -Force -ErrorAction SilentlyContinue
  }
}

function Read-Counter([string]$Path) {
  $v = Get-Content $Path -ErrorAction SilentlyContinue | Select-Object -First 1
  if ("$v" -match '^\d+$') { return [int]$v }
  return 0
}

function Write-Counter([string]$Path, [int]$n) {
  try { Set-Content -Path $Path -Value $n -Encoding UTF8 } catch { }
}

function Start-HostViaTask {
  if (Test-Path $lockPath) {
    $last = Get-Content $lockPath -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($last) {
      try {
        $age = (Get-Date) - [datetime]$last
        if ($age.TotalSeconds -lt $MinRestartGapSeconds) {
          Write-Log ("SKIP restart, last start was {0:N0}s ago (in-flight guard {1}s)" -f $age.TotalSeconds, $MinRestartGapSeconds)
          return $false
        }
      } catch { }
    }
  }

  Write-Log ("STARTING {0} task" -f $HostTaskName)
  (Get-Date -Format 'o') | Set-Content -Path $lockPath -Encoding UTF8
  try {
    $task = Get-ScheduledTask -TaskName $HostTaskName -ErrorAction Stop
    if ($task.State -eq 'Running') {
      Write-Log ("task {0} still marked Running; stopping it first" -f $HostTaskName)
      Stop-ScheduledTask -TaskName $HostTaskName -ErrorAction SilentlyContinue
      Start-Sleep -Seconds 2
    }
    Start-ScheduledTask -TaskName $HostTaskName
    Start-Sleep -Seconds 5
    $probe = Get-BridgeProbe
    if ($probe.State -eq 'ALIVE') {
      $pids = ($probe.Entries | ForEach-Object { $_.Pid }) -join ','
      Write-Log ("STARTED ok, pid={0}" -f $pids)
      return $true
    }
    Write-Log ("STARTED but probe says {0} (will re-check next cycle)" -f $probe.State)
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
    $state = & $DeployScript -Quiet -Restart
    $text = ($state | Where-Object { $_ -like 'BRIDGE *' } | Select-Object -Last 1)
    if ($text) { Write-Log ("bridge check: {0}" -f $text) }
  } catch {
    Write-Log ("bridge check failed: {0}" -f $_.Exception.Message)
  }
}

function Get-YoungestHostAgeSeconds($entries) {
  $minAge = $null
  foreach ($e in $entries) {
    $p = Get-Process -Id $e.Pid -ErrorAction SilentlyContinue
    if ($p) {
      $age = ((Get-Date) - $p.StartTime).TotalSeconds
      if ($null -eq $minAge -or $age -lt $minAge) { $minAge = $age }
    }
  }
  if ($null -eq $minAge) { return -1 }
  return $minAge
}

function Get-LLBotHealth {
  $proc = @(Get-Process -Name $LLBotProcessName -ErrorAction SilentlyContinue)
  $qq = @(Get-Process -Name 'QQ' -ErrorAction SilentlyContinue)
  $listen = @(Get-NetTCPConnection -LocalPort $OneBotPort -State Listen -ErrorAction SilentlyContinue)
  $ok = ($proc.Count -gt 0 -and $listen.Count -gt 0 -and $qq.Count -gt 0)
  return [pscustomobject]@{ Ok = $ok; Proc = $proc.Count; QQ = $qq.Count; Listen = $listen.Count }
}

function Start-LLBotViaTask {
  if (Test-Path $llbotLockPath) {
    $last = Get-Content $llbotLockPath -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($last) {
      try {
        $age = (Get-Date) - [datetime]$last
        if ($age.TotalSeconds -lt $LLBotStartGapSeconds) { return $false }
      } catch { }
    }
  }
  Write-Log ("LLBOT STARTING {0} task" -f $LLBotTaskName)
  (Get-Date -Format 'o') | Set-Content -Path $llbotLockPath -Encoding UTF8
  try {
    $task = Get-ScheduledTask -TaskName $LLBotTaskName -ErrorAction Stop
    $proc = @(Get-Process -Name $LLBotProcessName -ErrorAction SilentlyContinue)
    if ($task.State -eq 'Running' -or $proc.Count -gt 0) {
      Write-Log ("LLBOT restarting: stopping task {0} and stale {1} process" -f $LLBotTaskName, $LLBotProcessName)
      Stop-ScheduledTask -TaskName $LLBotTaskName -ErrorAction SilentlyContinue
      $proc | ForEach-Object { try { Stop-Process -Id $_.Id -Force -ErrorAction Stop } catch { } }
      Start-Sleep -Seconds 3
    }
    Start-ScheduledTask -TaskName $LLBotTaskName
    $deadline = (Get-Date).AddSeconds($LLBotWaitSeconds)
    do {
      Start-Sleep -Seconds 2
      $h = Get-LLBotHealth
    } while (-not $h.Ok -and (Get-Date) -lt $deadline)
    if ($h.Ok) {
      Write-Log ("LLBOT STARTED ok, proc={0} qq={1} listen={2}" -f $h.Proc, $h.QQ, $h.Listen)
      return $true
    }
    Write-Log ("LLBOT STARTED but not healthy yet (proc={0} qq={1} listen={2}; will re-check next cycle)" -f $h.Proc, $h.QQ, $h.Listen)
    return $true
  } catch {
    Write-Log ("LLBOT START FAILED: {0}" -f $_.Exception.Message)
    return $false
  }
}

function Invoke-LLBotCheck {
  $h = Get-LLBotHealth
  if ($h.Ok) {
    $prev = Get-Content $llbotStatePath -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($prev -ne 'ok') {
      Set-Content -Path $llbotStatePath -Value 'ok' -Encoding UTF8 -ErrorAction SilentlyContinue
      Write-Log ("LLBOT ALIVE proc={0} qq={1} listen={2}" -f $h.Proc, $h.QQ, $h.Listen)
    }
    return
  }
  $prev = Get-Content $llbotStatePath -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($prev -ne 'down') {
    Set-Content -Path $llbotStatePath -Value 'down' -Encoding UTF8 -ErrorAction SilentlyContinue
    Write-Log ("LLBOT DOWN (proc={0} qq={1} listen={2})" -f $h.Proc, $h.QQ, $h.Listen)
  }
  [void](Start-LLBotViaTask)
}

function Invoke-Cycle {
  $script:cycle += 1
  Initialize-Probe
  $probe = Get-BridgeProbe
  switch ($probe.State) {
    'ALIVE' {
      Write-Counter $timeoutCounterPath 0
      $bridged = @($probe.Entries | Where-Object { $_.Connected })
      if ($bridged.Count -gt 0) {
        Write-Counter $strikePath 0
        if ($Loop) { Write-Verbose ("alive+bridged pid=" + (($bridged | ForEach-Object { $_.Pid }) -join ',')) }
        else { Write-Log ("ALIVE pid=" + (($bridged | ForEach-Object { $_.Pid }) -join ',') + " (bridged)") }
      }
      else {
        $age = [int](Get-YoungestHostAgeSeconds $probe.Entries)
        $allPids = ($probe.Entries | ForEach-Object { $_.Pid }) -join ','
        if ($age -lt $ZombieGraceSeconds) {
          Write-Log ("host pid={0} up for {1}s but not bridged yet" -f $allPids, $age)
        }
        else {
          $strikes = (Read-Counter $strikePath) + 1
          Write-Counter $strikePath $strikes
          Write-Log ("ZOMBIE pid={0} alive {1}s with no OneBot connection (strike {2}/{3})" -f $allPids, $age, $strikes, $ZombieStrikesToRestart)
          if ($strikes -ge $ZombieStrikesToRestart) {
            foreach ($e in $probe.Entries) {
              try { Stop-Process -Id $e.Pid -Force -ErrorAction Stop; Write-Log ("killed zombie pid={0}" -f $e.Pid) } catch { }
            }
            Write-Counter $strikePath 0
            [void](Start-HostViaTask)
          }
        }
      }
    }
    'NONE' {
      Write-Counter $timeoutCounterPath 0
      Write-Counter $strikePath 0
      Write-Log 'DOWN 鈥?no --profile qqbot process found'
      [void](Start-HostViaTask)
    }
    'TIMEOUT' {
      $n = (Read-Counter $timeoutCounterPath) + 1
      Write-Counter $timeoutCounterPath $n
      Write-Log ("PROBE TIMEOUT after {0}s (consecutive {1}) 鈥?not starting this cycle" -f $ProbeTimeoutSeconds, $n)
      if ($n -ge $MaxConsecutiveProbeTimeouts) {
        Write-Log 'probe keeps timing out; forcing one start attempt'
        Write-Counter $timeoutCounterPath 0
        [void](Start-HostViaTask)
      }
    }
  }
  Invoke-LLBotCheck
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
