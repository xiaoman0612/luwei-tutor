$ErrorActionPreference='Continue'
function P([string]$s){ Write-Output $s }
P ('NOW=' + (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'))
$os = Get-CimInstance Win32_OperatingSystem
P ('UPTIME_H=' + [math]::Round(((Get-Date) - $os.LastBootUpTime).TotalHours,2) + ' BOOT=' + $os.LastBootUpTime.ToString('yyyy-MM-dd HH:mm:ss'))
P '== HOST PROCESSES =='
$hp = Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -match '--profile\s+qqbot' }
foreach($x in $hp){ P ('pid=' + $x.ProcessId + ' created=' + $x.CreationDate + ' parent=' + $x.ParentProcessId) }
P ('host_count=' + @($hp).Count)
P '== PORTS =='
foreach($pt in @(3001,3080)){
  $l = Get-NetTCPConnection -LocalPort $pt -State Listen -ErrorAction SilentlyContinue
  P ("{0} listening={1} pid={2}" -f $pt,[bool]$l,$(if($l){($l | Select-Object -First 1).OwningProcess}else{0}))
}
$est = Get-NetTCPConnection -RemotePort 3001 -State Established -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique
P ('established_to_3001_pids=' + (@($est) -join ','))
P '== TASKS =='
foreach($n in 'LuweiHost','LuweiLLBot','LuweiWatchdog','LuweiBootAudit'){
  $t = Get-ScheduledTask -TaskName $n -ErrorAction SilentlyContinue
  $i = Get-ScheduledTaskInfo -TaskName $n -ErrorAction SilentlyContinue
  if($t){ P ("{0} state={1} lastRun={2} result=0x{3:X} next={4}" -f $n,$t.State,$i.LastRunTime,$i.LastTaskResult,$i.NextRunTime) } else { P ("{0} MISSING" -f $n) }
}
P '== WATCHDOG LOG TAIL =='
P (((Get-Content (Join-Path $env:USERPROFILE '.dsh\qqbot-watchdog.log') -Tail 8 -ErrorAction SilentlyContinue) -join "`n"))
P '== HOST LOG TAIL =='
P (((Get-Content 'C:\luwei\work\logs\host.out.log' -Tail 8 -ErrorAction SilentlyContinue) -join "`n"))
P '== HOST BRIDGE CONNECTS (last 3) =='
P (((Select-String -Path 'C:\luwei\work\logs\host.out.log' -Pattern 'onebot ws connected' -ErrorAction SilentlyContinue | Select-Object -Last 3) | ForEach-Object { $_.Line }) -join "`n")
$errf = Get-Item 'C:\luwei\work\logs\host.err.log' -ErrorAction SilentlyContinue
if($errf){ P ('host.err.log size=' + $errf.Length + ' mtime=' + $errf.LastWriteTime) }
P '== LLBOT LOG TAIL =='
$lf = Get-ChildItem 'C:\luwei\llbot\bin\llbot\data\logs' -Filter 'llbot-*.log' -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1
if($lf){ P ('log=' + $lf.Name + ' mtime=' + $lf.LastWriteTime); P (((Get-Content $lf.FullName -Tail 6) -join "`n")) } else { P 'no llbot log' }
P '== BOOT AUDIT TAIL =='
P (((Get-Content 'C:\luwei\work\logs\boot-audit.log' -Tail 3 -ErrorAction SilentlyContinue) -join "`n"))
P '== DONE =='
