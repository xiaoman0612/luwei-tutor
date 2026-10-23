# start-qqbot.ps1 — bring the QQ maths-tutor bot back up after a shutdown.
#
# Run this ONCE after logging in (double-click, or: powershell -File start-qqbot.ps1).
# It is idempotent: anything already running is left alone.
#
# Order matters, and each step is reported so a failure is never silent:
#   1. NapCat + QQ must be up and the OneBot WS port (3001) must be listening —
#      the bridge only connects outward to it.
#   2. DSH host for the `qqbot` profile.
#   3. A watchdog loop that restarts the host if it ever dies.
[CmdletBinding()]
param(
  [int]$OneBotPort = 3001,
  [string]$DshBin = 'C:\Users\<you>\AppData\Roaming\npm\node_modules\@deepseek-ai\dsh\lib\bin.js',
  [string]$ProfileDir = "$env:USERPROFILE\.dsh\profiles\qqbot",
  [string]$Watchdog = 'D:\ds workpart\qqbot-watchdog.ps1',
  [string]$NodeExe = 'node'
)

$ErrorActionPreference = 'Continue'

function Say([string]$Text, [string]$Level = 'info') {
  $stamp = Get-Date -Format 'HH:mm:ss'
  switch ($Level) {
    'ok'   { Write-Host "[$stamp]  OK   $Text" -ForegroundColor Green }
    'warn' { Write-Host "[$stamp]  WARN $Text" -ForegroundColor Yellow }
    'err'  { Write-Host "[$stamp]  FAIL $Text" -ForegroundColor Red }
    default { Write-Host "[$stamp]  ..   $Text" -ForegroundColor Gray }
  }
}

function Test-Port([int]$Port) {
  try {
    $client = New-Object System.Net.Sockets.TcpClient
    $ok = $client.ConnectAsync('127.0.0.1', $Port).Wait(3000)
    $client.Close()
    return $ok
  } catch { return $false }
}

Write-Host ''
Write-Host '=== QQ 机器人启动 ===' -ForegroundColor Cyan
Write-Host ''

# ── 1. NapCat / QQ ──────────────────────────────────────────────────────────
$napcat = Get-Process -Name 'NapCatQQ-Desktop' -ErrorAction SilentlyContinue
$qq = Get-Process -Name 'QQ' -ErrorAction SilentlyContinue |
  Where-Object { $_.MainWindowTitle -ne '' -or $_.WorkingSet64 -gt 200MB } |
  Select-Object -First 1

if ($napcat) { Say 'NapCat 桌面版已在运行' 'ok' } else { Say 'NapCat 桌面版未运行' 'warn' }

if (Test-Port $OneBotPort) {
  Say "OneBot WebSocket 端口 $OneBotPort 已就绪" 'ok'
} else {
  Say "OneBot WebSocket 端口 $OneBotPort 未监听" 'err'
  Write-Host ''
  Write-Host '  请先做这两件事,然后重新运行本脚本:' -ForegroundColor Yellow
  Write-Host '   1. 启动 NapCatQQ Desktop(D:\luwei\NapCatQQ-Desktop.exe 或开始菜单)'
  Write-Host '   2. 确认 QQ 号 <BOT_QQ> 已登录(NapCat 里显示在线)'
  Write-Host ''
  Write-Host '  如果 NapCat 里显示已登录但端口仍不通,去它的 WebUI 检查网络配置:' -ForegroundColor Yellow
  Write-Host '   网络配置 → WebSocket 服务器 → 启用,地址 127.0.0.1:3001' -ForegroundColor Yellow
  Write-Host ''
  exit 1
}

# ── 2. DSH host ─────────────────────────────────────────────────────────────
# 先对齐桥接插件:node_modules 里的 @yachangchang/dsh-qq-bridge 是 npm 管的目录,
# 任何 `npm install` 都会用 registry 版本盖掉本地 fork(@ 门控 / 引用解析 / 私聊
# 对所有人开放会一起消失)。deploy-qq-bridge.ps1 检测并修好,host 启动时生效。
$DeployScript = 'D:\ds workpart\deploy-qq-bridge.ps1'
if (Test-Path $DeployScript) {
  $bridgeOut = & $DeployScript -Quiet
  $bridgeText = ($bridgeOut | Where-Object { $_ -like 'BRIDGE *' } | Select-Object -Last 1)
  if ($bridgeText -match 'PINNED|COPY-OK') { Say "桥接插件 $bridgeText" 'ok' }
  else { Say "桥接插件 $bridgeText(已按 fork 修好,host 起来就生效)" 'warn' }
} else {
  Say "找不到 $DeployScript(fork 被覆盖时不会自动恢复)" 'warn'
}

$host_ = Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
  Where-Object { $_.CommandLine -match '--profile\s+qqbot' }

if ($host_) {
  Say ("DSH qqbot host 已在运行 (pid {0})" -f ($host_.ProcessId -join ',')) 'ok'
} else {
  Say 'DSH qqbot host 未运行,启动中…'
  Start-Process -FilePath $NodeExe `
    -ArgumentList @($DshBin, '--profile', 'qqbot') `
    -WorkingDirectory $ProfileDir `
    -WindowStyle Hidden `
    -RedirectStandardError "$env:USERPROFILE\.dsh\qqbot-host.err.log" `
    -RedirectStandardOutput "$env:USERPROFILE\.dsh\qqbot-host.out.log"
  Start-Sleep -Seconds 8
  $host_ = Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -match '--profile\s+qqbot' }
  if ($host_) { Say ("DSH host 已启动 (pid {0})" -f ($host_.ProcessId -join ',')) 'ok' }
  else { Say 'DSH host 启动失败,查看 ~/.dsh/qqbot-host.err.log' 'err'; exit 1 }
}

# ── 3. watchdog ─────────────────────────────────────────────────────────────
if (Test-Path $Watchdog) {
  $wd = Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -match 'qqbot-watchdog' -and $_.CommandLine -match '\-Loop' }
  if ($wd) {
    Say '看门狗已在运行' 'ok'
  } else {
    Say '启动看门狗(独立窗口,可最小化;关掉它 = 失去自动重启)'
    # 路径含空格:必须作为「一个带引号的参数」传给 -File,否则 PowerShell 5.1
    # 会把它拆成 D:\ds,子进程秒退,而父进程仍然报“已启动”。
    $quoted = '"' + $Watchdog + '"'
    Start-Process -FilePath 'powershell.exe' `
      -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $quoted, '-Loop') `
      -WindowStyle Minimized
    Start-Sleep -Seconds 5
    $wd = Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" -ErrorAction SilentlyContinue |
      Where-Object { $_.CommandLine -match 'qqbot-watchdog' -and $_.CommandLine -match '\-Loop' }
    if ($wd) {
      Say ("看门狗已启动 (pid {0})" -f ($wd.ProcessId -join ',')) 'ok'
    } else {
      Say '看门狗没能存活,请手动启动以查看报错:' 'err'
      Write-Host "   powershell -NoProfile -ExecutionPolicy Bypass -File `"$Watchdog`" -Loop" -ForegroundColor Yellow
    }
  }
} else {
  Say "找不到看门狗脚本 $Watchdog(跳过;host 崩溃后不会自动恢复)" 'warn'
}

Write-Host ''
Write-Host '=== 就绪 ===' -ForegroundColor Cyan
Write-Host '现在可以用手机 QQ 给 <BOT_QQ> 发题了。'
Write-Host ''
Write-Host '排查用日志:' -ForegroundColor Gray
Write-Host '  收发记录  C:\ProgramData\NapCatQQ Desktop\logs\bots\bots\<BOT_QQ>.log'
Write-Host "  host 错误 $env:USERPROFILE\.dsh\qqbot-host.err.log"
Write-Host "  看门狗    $env:USERPROFILE\.dsh\qqbot-watchdog.log"
Write-Host ''
