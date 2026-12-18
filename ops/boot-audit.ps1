# boot-audit.ps1 — one line per boot, so "did it reboot again, and why" is answerable
# without re-digging the whole event log.
#
# Runs at startup (task: LuweiBootAudit, /sc onstart /delay 1min, SYSTEM).
# Appends to C:\luwei\work\logs\boot-audit.log.
# ASCII output on purpose (this box's console mangles UTF-8).
$ErrorActionPreference = 'Continue'
$logDir = 'C:\luwei\work\logs'
if (-not (Test-Path $logDir)) { New-Item -ItemType Directory -Force -Path $logDir | Out-Null }
$log = Join-Path $logDir 'boot-audit.log'

$os = Get-CimInstance Win32_OperatingSystem
$boot = $os.LastBootUpTime
$now = Get-Date

# What ended the previous session? Look for the newest shutdown evidence before this boot.
$reason = '(no shutdown event found)'
try {
  $ids = 1074, 6008, 41
  $ev = Get-WinEvent -FilterHashtable @{ LogName = 'System'; Id = $ids; StartTime = $boot.AddHours(-24); EndTime = $boot } -MaxEvents 20 -ErrorAction SilentlyContinue
  if ($ev) {
    $e = $ev | Sort-Object TimeCreated -Descending | Select-Object -First 1
    $detail = ''
    try {
      $x = [xml]$e.ToXml()
      $d = @{}
      foreach ($n in $x.Event.EventData.Data) { $d[$n.Name] = $n.'#text' }
      if ($e.Id -eq 1074) {
        $detail = 'proc=' + (Split-Path -Leaf ($d['param1'])) + ' reason=' + ($d['param2'] -replace '[\r\n]+', '') + ' type=' + $d['shutdownType']
      }
      elseif ($e.Id -eq 41) { $detail = 'bugcheck=' + $d['BugcheckCode'] + ' powerButtonTimestamp=' + $d['PowerButtonTimestamp'] }
      elseif ($e.Id -eq 6008) { $detail = 'unexpected shutdown' }
    } catch { }
    $reason = 'id=' + $e.Id + ' at=' + $e.TimeCreated.ToString('MM-dd HH:mm:ss') + ' ' + $detail
  }
} catch { $reason = 'event query failed: ' + $_.Exception.Message }

$bootsWeek = @(Get-WinEvent -FilterHashtable @{ LogName = 'System'; Id = 6005; StartTime = $now.AddDays(-7) } -ErrorAction SilentlyContinue).Count
$id1074Week = @(Get-WinEvent -FilterHashtable @{ LogName = 'System'; Id = 1074; StartTime = $now.AddDays(-7) } -ErrorAction SilentlyContinue).Count

$line = '{0}  boot={1}  uptime_h={2}  boots_7d={3}  shutdowns_7d={4}  prev_shutdown: {5}' -f `
  $now.ToString('yyyy-MM-dd HH:mm:ss'), $boot.ToString('yyyy-MM-dd HH:mm:ss'), [math]::Round(($now - $boot).TotalHours, 3), $bootsWeek, $id1074Week, $reason
Add-Content -Path $log -Value $line -Encoding UTF8
$line
