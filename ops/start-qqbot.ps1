# start-qqbot.ps1 — bring up the Luwei stack on the Windows deployment machine.
#
# Order matters: the protocol end (LLBot + QQ, OneBot 11 WS :3001) must be
# listening before the DSH host connects, and the host must be up before the
# watchdog can keep it alive. Everything here is idempotent: already-running
# pieces are left alone.
#
# The registered scheduled tasks are the source of truth for HOW each piece
# runs (same command lines as the boot path):
#   LuweiLLBot     -> C:\luwei\llbot\LuckyLillia.exe        (ONLOGON)
#   LuweiHost      -> node dsh\lib\bin.js --profile qqbot    (ONLOGON, cwd C:\luwei\work)
#   LuweiWatchdog  -> qqbot-watchdog.ps1                     (every 2 minutes)
#   LuweiBootAudit -> boot-audit.ps1                         (ONSTART, SYSTEM)
#
# USAGE
#   powershell -NoProfile -ExecutionPolicy Bypass -File C:\luwei\work\start-qqbot.ps1
#   ... -OneBotPort 3001 -NoHostStart   (only protocol end + bridge + watchdog)
[CmdletBinding()]
param(
  [int]$OneBotPort = 3001,
  [string]$WorkDir = 'C:\luwei\work',
  [string]$ProfileDir = "$env:USERPROFILE\.dsh\profiles\qqbot",
  [string]$NodeExe = 'C:\luwei\node\node.exe',
  [string]$DshBin = 'C:\luwei\node\node_modules\@deepseek-ai\dsh\lib\bin.js',
  [string]$LLBotExe = 'C:\luwei\llbot\LuckyLillia.exe',
  [string]$LLBotTask = 'LuweiLLBot',
  [string]$HostTask = 'LuweiHost',
  [string]$WatchdogTask = 'LuweiWatchdog',
  [int]$LLBotWaitSeconds = 60,
  [switch]$NoHostStart
)

$ErrorActionPreference = 'Continue'
function Say([string]$s) { Write-Host ('[{0}] {1}' -f (Get-Date -Format 'HH:mm:ss'), $s) }

function Get-PortOwner([int]$Port) {
  $c = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
  if ($c) { return ($c | Select-Object -First 1).OwningProcess }
  return 0
}
function Test-LlbotProcess {
  return [bool](Get-Process -Name 'LuckyLillia' -ErrorAction SilentlyContinue)
}
function Get-HostProcesses {
  return @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -match '--profile\s+qqbot' })
}
function Start-TaskIfNeeded([string]$TaskName) {
  $t = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  if (-not $t) { Say "task $TaskName not found"; return $false }
  Start-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  return $true
}

# ---- 1. protocol end: LLBot + QQ -------------------------------------------
Say '== LLBot / OneBot =='
$owner = Get-PortOwner $OneBotPort
if ($owner -and (Test-LlbotProcess)) {
  Say "LLBot already up (pid $((Get-Process LuckyLillia | Select-Object -First 1).Id)); OneBot port $OneBotPort owner pid=$owner"
} else {
  if (-not (Test-LlbotProcess)) {
    if (Test-Path $LLBotExe) {
      Say 'LLBot not running -> Start-ScheduledTask LuweiLLBot'
      if (-not (Start-TaskIfNeeded $LLBotTask)) {
        Say "starting $LLBotExe directly"
        Start-Process -FilePath $LLBotExe -WorkingDirectory (Split-Path -Parent $LLBotExe) -WindowStyle Hidden
      }
    } else {
      Say "WARN LLBot exe not found: $LLBotExe"
    }
  }
  $deadline = (Get-Date).AddSeconds($LLBotWaitSeconds)
  while ((Get-Date) -lt $deadline) {
    if (Get-PortOwner $OneBotPort) { break }
    Start-Sleep -Seconds 3
  }
  $owner = Get-PortOwner $OneBotPort
  if ($owner) { Say "OneBot port $OneBotPort listening, owner pid=$owner" }
  else { Say "WARN OneBot port $OneBotPort not listening after ${LLBotWaitSeconds}s (QQ 可能还没登录，看 LLBot 日志/网页)" }
}

# ---- 2. bridge drift check / repair -----------------------------------------
Say '== bridge fork =='
$deploy = Join-Path $WorkDir 'deploy-qq-bridge.ps1'
if (Test-Path $deploy) {
  & powershell -NoProfile -ExecutionPolicy Bypass -File $deploy -Quiet | ForEach-Object { Say $_ }
} else { Say "WARN deploy script missing: $deploy" }

# ---- 3. DSH host (profile qqbot) --------------------------------------------
Say '== DSH host =='
$hosts = Get-HostProcesses
if ($hosts.Count -gt 0) {
  Say ("host already running: pid=" + (($hosts | ForEach-Object { $_.ProcessId }) -join ','))
} elseif (-not $NoHostStart) {
  if (-not (Start-TaskIfNeeded $HostTask)) {
    $logDir = Join-Path $WorkDir 'logs'
    if (-not (Test-Path $logDir)) { New-Item -ItemType Directory -Force -Path $logDir | Out-Null }
    Say 'starting host directly'
    Start-Process -FilePath $NodeExe `
      -ArgumentList @($DshBin, '--profile', 'qqbot') `
      -WorkingDirectory $WorkDir -WindowStyle Hidden `
      -RedirectStandardOutput (Join-Path $logDir 'host.out.log') `
      -RedirectStandardError (Join-Path $logDir 'host.err.log') | Out-Null
  }
  $deadline = (Get-Date).AddSeconds(20)
  while ((Get-Date) -lt $deadline) {
    if ((Get-HostProcesses).Count -gt 0) { break }
    Start-Sleep -Seconds 2
  }
  $hosts = Get-HostProcesses
  if ($hosts.Count -gt 0) { Say ("host started: pid=" + (($hosts | ForEach-Object { $_.ProcessId }) -join ',')) }
  else { Say 'WARN host still not running; check logs\host.err.log' }
}

# ---- 4. watchdog ------------------------------------------------------------
Say '== watchdog =='
$t = Get-ScheduledTask -TaskName $WatchdogTask -ErrorAction SilentlyContinue
if ($t) {
  if ($t.State -ne 'Running') { Start-ScheduledTask -TaskName $WatchdogTask -ErrorAction SilentlyContinue }
  $t2 = Get-ScheduledTask -TaskName $WatchdogTask -ErrorAction SilentlyContinue
  Say "task $WatchdogTask state=$($t2.State)"
} else {
  $wd = Join-Path $WorkDir 'qqbot-watchdog.ps1'
  $wproc = Get-CimInstance Win32_Process -Filter "Name='powershell.exe' OR Name='pwsh.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -match 'qqbot-watchdog' }
  if (-not $wproc -and (Test-Path $wd)) {
    Say 'task missing -> starting watchdog script'
    Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-File',$wd,'-Loop') -WindowStyle Hidden
  }
  Say "watchdog process count=$(@($wproc).Count)"
}

# ---- 5. summary -------------------------------------------------------------
Say '== summary =='
$owner = Get-PortOwner $OneBotPort
$est = Get-NetTCPConnection -RemotePort $OneBotPort -State Established -ErrorAction SilentlyContinue |
  Select-Object -ExpandProperty OwningProcess -Unique
Say ("OneBot :{0} listen={1} owner={2}; bridge established pids={3}; host pids={4}; LLBot proc={5}" -f `
  $OneBotPort, [bool]$owner, $owner, (@($est) -join ','), (((Get-HostProcesses) | ForEach-Object { $_.ProcessId }) -join ','), [bool](Test-LlbotProcess))
Say 'logs: C:\luwei\work\logs\host.out.log / host.err.log; watchdog: %USERPROFILE%\.dsh\qqbot-watchdog.log; health: ops\health-now.ps1'