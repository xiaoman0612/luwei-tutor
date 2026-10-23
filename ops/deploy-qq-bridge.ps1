# deploy-qq-bridge.ps1 — keep the QQ bridge plugin pinned to the local fork.
#
# WHY THIS EXISTS
#   `~/.dsh/profiles/qqbot/node_modules/@yachangchang/dsh-qq-bridge` is an
#   npm-managed directory. Any `npm install` in the profile re-materialises it
#   from the registry (`"@yachangchang/dsh-qq-bridge": "^1.0.6"` in
#   package.json) and silently replaces the local fork — the fork's @-mention
#   gate, quoted-message resolution and "answer anyone's DM" then disappear.
#
# WHAT IT DOES
#   * Default action: report the state of the deployed plugin vs the fork, and
#     REPAIR it when they differ (re-create the directory junction when the
#     profile declares the fork as a `file:` dependency, otherwise copy the
#     fork over the deployed copy).
#   * `-Verify`: report only, never touch anything (used by the watchdog).
#   * `-Restart`: after a repair, restart the qqbot host — but only when it is
#     idle (no QQ session activity within `-IdleSeconds`), because restarting
#     mid-turn loses the whole answer.
#
# PINNED LAYOUT (what "healthy" looks like)
#   profile package.json:  "@yachangchang/dsh-qq-bridge": "file:D:/ds workpart/bridge-fork/dsh-qq-bridge"
#   node_modules/@yachangchang/dsh-qq-bridge  ->  junction to that fork directory
#   With that in place `npm install` can only re-create the link: the fork's
#   files themselves are never overwritten.
#
# USAGE
#   powershell -NoProfile -ExecutionPolicy Bypass -File "D:\ds workpart\deploy-qq-bridge.ps1"
#   powershell -NoProfile -ExecutionPolicy Bypass -File "D:\ds workpart\deploy-qq-bridge.ps1" -Verify
#   powershell -NoProfile -ExecutionPolicy Bypass -File "D:\ds workpart\deploy-qq-bridge.ps1" -Restart
#
# NOTE: this script never calls `exit`, so it is safe to run in-process from the
# watchdog / start-qqbot.ps1. Every run prints exactly one `BRIDGE <STATE> ...`
# line, which those callers parse.
[CmdletBinding()]
param(
  [switch]$Verify,
  [switch]$Quiet,
  [switch]$Restart,
  [string]$Fork = 'D:\ds workpart\bridge-fork\dsh-qq-bridge',
  [string]$ProfileDir = "$env:USERPROFILE\.dsh\profiles\qqbot",
  [string]$Target,
  [string]$PackageName = '@yachangchang/dsh-qq-bridge',
  # LOCAL: the other file: plugin of this deployment. Because npm links file:
  # deps, it is loaded from the WORKSPACE, so its own `import
  # '@deepseek-ai/dsh-tools'` needs a shim inside the plugin directory
  # (2026-09-30 incident: preset dsh-qq-math failed to mount with
  # "Cannot find package '@deepseek-ai/dsh-tools'").
  [string]$ImageFetchDir = 'D:\ds workpart\math-preset\image-fetch',
  [string]$DshToolsFallback = 'C:\Users\<you>\AppData\Roaming\npm\node_modules\@deepseek-ai\dsh\node_modules\@deepseek-ai\dsh-tools',
  [string]$DshBin = 'C:\Users\<you>\AppData\Roaming\npm\node_modules\@deepseek-ai\dsh\lib\bin.js',
  [string]$NodeExe = 'node',
  [int]$IdleSeconds = 900,
  [string]$LogPath = "$env:USERPROFILE\.dsh\qqbot-watchdog.log"
)

$ErrorActionPreference = 'Continue'

if (-not $Target) {
  $Target = Join-Path $ProfileDir ('node_modules\' + ($PackageName -replace '/', '\'))
}

function Write-Line([string]$Message) {
  $line = '{0} [deploy-qq-bridge] {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Message
  if (-not $Quiet) { Write-Host $line }
  $dir = Split-Path -Parent $LogPath
  if ($dir -and (Test-Path $dir)) { Add-Content -Path $LogPath -Value $line -Encoding UTF8 -ErrorAction SilentlyContinue }
}

# Exactly one `BRIDGE <STATE> <detail>` line goes to the pipeline: the watchdog
# and start-qqbot.ps1 parse it, humans read it too.
function Write-State([string]$State, [string]$Detail) {
  $text = "BRIDGE $State $Detail"
  Write-Line $text
  Write-Output $text
}

# Files that decide the behaviour of the deployed plugin. `node_modules` and
# the .test.mjs files are deliberately excluded: the fork's own deps are not
# part of the deployed copy when the target is a plain copy.
function Get-Manifest([string]$Root) {
  $files = @{}
  if (-not (Test-Path $Root)) { return $null }
  $dist = Join-Path $Root 'dist'
  if (-not (Test-Path $dist)) { return $null }
  Get-ChildItem $dist -Recurse -File | ForEach-Object {
    $rel = $_.FullName.Substring($dist.Length).TrimStart('\')
    if ($rel -notlike '*.test.mjs') {
      $files[$rel] = (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash
    }
  }
  $pkg = Join-Path $Root 'package.json'
  if (Test-Path $pkg) { $files['..\package.json'] = (Get-FileHash -LiteralPath $pkg -Algorithm SHA256).Hash }
  return $files
}

function Compare-Manifest($ForkManifest, $TargetManifest) {
  $missing = @()
  $changed = @()
  $extra = @()
  foreach ($key in $ForkManifest.Keys) {
    if (-not $TargetManifest.ContainsKey($key)) { $missing += $key }
    elseif ($TargetManifest[$key] -ne $ForkManifest[$key]) { $changed += $key }
  }
  foreach ($key in $TargetManifest.Keys) {
    if (-not $ForkManifest.ContainsKey($key)) { $extra += $key }
  }
  return @{ Missing = $missing; Changed = $changed; Extra = $extra }
}

function Test-IsLink([string]$Path) {
  if (-not (Test-Path $Path)) { return $false }
  try {
    $item = Get-Item -LiteralPath $Path -Force -ErrorAction Stop
    return (($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0)
  } catch { return $false }
}

function Get-LinkTarget([string]$Path) {
  try {
    $item = Get-Item -LiteralPath $Path -Force -ErrorAction Stop
    $t = $item.Target
    if ($t -is [array]) { $t = $t[0] }
    if (-not $t) { return '' }
    return [string]$t
  } catch { return '' }
}

# The profile's package.json is the source of truth for the *intent*: a `file:`
# dependency means "this plugin is the local fork, keep it linked".
function Test-PinnedIntent {
  $pkg = Join-Path $ProfileDir 'package.json'
  if (-not (Test-Path $pkg)) { return $false }
  try {
    $json = Get-Content $pkg -Raw | ConvertFrom-Json
    $dep = $json.dependencies.$PackageName
    if (-not $dep) { return $false }
    return ([string]$dep).ToLower().StartsWith('file:')
  } catch { return $false }
}

function Remove-Deployed {
  # A junction is removed with its link only; Remove-Item -Recurse on a junction
  # in PS 5.1 deletes the LINK, not the fork contents, but be explicit anyway.
  if (Test-IsLink $Target) {
    cmd /c rmdir "$Target" | Out-Null
    return
  }
  Remove-Item -LiteralPath $Target -Recurse -Force -ErrorAction SilentlyContinue
}

function New-Junction([string]$Path, [string]$LinkTo) {
  $parent = Split-Path -Parent $Path
  if (-not (Test-Path $parent)) { New-Item -ItemType Directory -Force -Path $parent | Out-Null }
  cmd /c mklink /J "$Path" "$LinkTo" | Out-Null
}

function Copy-Fork {
  New-Item -ItemType Directory -Force -Path $Target | Out-Null
  Copy-Item -Path (Join-Path $Fork '*') -Destination $Target -Recurse -Force
}

# ---- idle / restart ---------------------------------------------------------
function Get-QqHostProcess {
  Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -match '--profile\s+qqbot' }
}

function Get-WatchdogProcess {
  Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -match 'qqbot-watchdog' -and $_.CommandLine -match '\-Loop' }
}

# Newest QQ-session write = the last time any QQ chat drove the agent.
function Get-NewestQqActivity {
  $dsh = Join-Path $env:USERPROFILE '.dsh'
  $candidates = @()
  $candidates += Get-ChildItem (Join-Path $dsh 'sessions') -Recurse -Force -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -like 'qq-*' } | Select-Object -ExpandProperty LastWriteTime
  $candidates += Get-ChildItem (Join-Path $dsh 'storages\session_projcache\sessions') -Force -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -like 'qq-*' } | Select-Object -ExpandProperty LastWriteTime
  if ($candidates.Count -eq 0) { return $null }
  return ($candidates | Sort-Object -Descending | Select-Object -First 1)
}

function Restart-HostIfIdle {
  $host_ = Get-QqHostProcess
  if (-not $host_) { Write-Line 'host 未运行,无需重启'; return }
  $newest = Get-NewestQqActivity
  if ($newest) {
    $idle = ((Get-Date) - $newest).TotalSeconds
    if ($idle -lt $IdleSeconds) {
      Write-Line ('host 正在使用中(最近 QQ 会话活动 {0:N0}s 前),跳过重启:请空闲时手动重启 host' -f $idle)
      return
    }
  }
  $watchdog = Get-WatchdogProcess
  Write-Line ('重启 host (pid {0});看门狗将自动拉起' -f (($host_.ProcessId) -join ','))
  Stop-Process -Id $host_.ProcessId -Force -ErrorAction SilentlyContinue
  if (-not $watchdog) {
    Write-Line '未发现看门狗,直接拉起 host'
    Start-Process -FilePath $NodeExe `
      -ArgumentList @($DshBin, '--profile', 'qqbot') `
      -WorkingDirectory $ProfileDir `
      -WindowStyle Hidden `
      -RedirectStandardError (Join-Path $env:USERPROFILE '.dsh\qqbot-host.err.log') `
      -RedirectStandardOutput (Join-Path $env:USERPROFILE '.dsh\qqbot-host.out.log') `
      -ErrorAction SilentlyContinue
  }
}

# ---- image-fetch(file: 插件)的 DSH 内部依赖 ---------------------------------
# npm 把 file: 依赖装成指向工作区的联接,插件的 realpath 就落在 D:\ds workpart\...,
# 于是插件内部 `import '@deepseek-ai/dsh-tools'` 向上找不到 DSH 自带的包
# (那包只在 CLI 树 / ~\.dsh\profiles\node_modules 里)。修法:在插件目录里放一份
# 指向已安装 dsh-tools 的联接,插件就自带依赖、与它在 node_modules 里是拷贝还是
# 联接无关。
function Get-ImageFetchShimPath {
  return (Join-Path $ImageFetchDir 'node_modules\@deepseek-ai\dsh-tools')
}

function Get-ImageFetchShimState {
  if (-not (Test-Path (Join-Path $ImageFetchDir 'package.json'))) { return 'na' }
  if (Test-Path (Join-Path (Get-ImageFetchShimPath) 'package.json')) { return 'ok' }
  return 'missing'
}

function Find-DshTools {
  $cands = @(
    (Join-Path $env:USERPROFILE '.dsh\profiles\node_modules\@deepseek-ai\dsh-tools'),
    $DshToolsFallback
  )
  foreach ($c in $cands) {
    if ($c -and (Test-Path (Join-Path $c 'package.json'))) { return $c }
  }
  return ''
}

function Repair-ImageFetchShim {
  $real = Find-DshTools
  if (-not $real) { Write-Line '找不到 @deepseek-ai/dsh-tools,无法修复 image-fetch 的导入'; return $false }
  $shim = Get-ImageFetchShimPath
  $parent = Split-Path -Parent $shim
  if (-not (Test-Path $parent)) { New-Item -ItemType Directory -Force -Path $parent | Out-Null }
  if (Test-Path $shim) { Remove-Item -LiteralPath $shim -Recurse -Force -ErrorAction SilentlyContinue }
  cmd /c mklink /J "$shim" "$real" | Out-Null
  $ok = Test-Path (Join-Path $shim 'package.json')
  if ($ok) { Write-Line ("已建立联接: {0} -> {1}" -f $shim, $real) }
  return $ok
}

# ---- main -------------------------------------------------------------------
if (-not (Test-Path $Fork)) { Write-State 'ERROR' "fork not found: $Fork"; return }

$forkManifest = Get-Manifest $Fork
if (-not $forkManifest) { Write-State 'ERROR' "fork has no dist/: $Fork"; return }

$pinnedIntent = Test-PinnedIntent
$deployed = Test-Path $Target

# image-fetch 的 dsh-tools 联接:先处理,结果并入最终状态行。
$shimMissing = $false
$shimNote = ''
$shimState = Get-ImageFetchShimState
if ($shimState -eq 'missing') {
  if ($Verify) {
    $shimMissing = $true
    $shimNote = '; image-fetch dsh-tools shim MISSING (preset 会挂载失败)'
  } else {
    Write-Line 'image-fetch 缺 @deepseek-ai/dsh-tools 联接,补上'
    if (Repair-ImageFetchShim) { $shimNote = '; image-fetch shim repaired' } else { $shimNote = '; image-fetch shim REPAIR FAILED' }
  }
} elseif ($shimState -eq 'ok') {
  $shimNote = '; image-fetch shim ok'
}

if ($deployed) {
  $isLink = Test-IsLink $Target
  $linkTo = Get-LinkTarget $Target
  # Cheap path for the healthy pinned layout: when the deployed directory IS a
  # link to the fork, both sides are literally the same files — no hashing.
  $forkPath = (Resolve-Path $Fork).Path.TrimEnd('\')
  $linkPath = ''
  if ($linkTo) { $linkPath = $linkTo.TrimEnd('\') }
  if ($isLink -and $linkPath -and ($linkPath -ieq $forkPath) -and (Test-Path (Join-Path $Target 'dist\security.js'))) {
    if ($shimMissing) { Write-State 'DRIFT' ("image-fetch dsh-tools shim missing at {0}" -f (Get-ImageFetchShimPath)); return }
    if ($shimNote -like '*repaired*') {
      Write-State 'REPAIRED' 'image-fetch dsh-tools shim re-created; restart the host to load it'
      if ($Restart) { Restart-HostIfIdle }
      return
    }
    Write-State 'PINNED' ("target -> {0}{1}" -f $linkTo, $shimNote)
    return
  }

  $targetManifest = Get-Manifest $Target
  if (-not $targetManifest) {
    $diff = @{ Missing = @('<no dist/>'); Changed = @(); Extra = @() }
  } else {
    $diff = Compare-Manifest $forkManifest $targetManifest
  }
  $drift = ($diff.Missing.Count + $diff.Changed.Count + $diff.Extra.Count) -gt 0

  if (-not $drift) {
    if ($shimMissing) { Write-State 'DRIFT' ("image-fetch dsh-tools shim missing at {0}" -f (Get-ImageFetchShimPath)); return }
    if ($isLink) {
      Write-State 'PINNED' ("target -> {0}; {1} files identical{2}" -f $linkTo, $forkManifest.Count, $shimNote)
    } elseif ($pinnedIntent) {
      Write-State 'COPY-OK' ("content identical but NOT a link (re-run npm install to re-link){0}" -f $shimNote)
    } else {
      Write-State 'COPY-OK' ("content identical (unpinned: npm install can overwrite it again){0}" -f $shimNote)
    }
    return
  }

  $detail = 'missing={0} changed={1} extra={2}' -f $diff.Missing.Count, $diff.Changed.Count, $diff.Extra.Count
  if ($Verify) {
    Write-State 'DRIFT' ("$detail; deployed at $Target$shimNote")
    return
  }
  Write-Line ("检测到覆盖/漂移($detail),开始修复")
} else {
  if ($Verify) { Write-State 'MISSING' "not installed at $Target"; return }
  Write-Line "插件未安装,开始部署"
}

Remove-Deployed
if ($pinnedIntent) {
  New-Junction $Target (Resolve-Path $Fork).Path
  Write-Line "已重建联接: $Target -> $Fork"
} else {
  Copy-Fork
  Write-Line "fork 已复制到 $Target(未固定:profile 的 package.json 仍指向 registry 版本)"
}

$after = Get-Manifest $Target
$leftover = 0
if ($after) {
  # NOTE: do not name this `$verify` — PowerShell is case-insensitive and
  # `$Verify` is the script's switch parameter (assigning to it throws).
  $check = Compare-Manifest $forkManifest $after
  $leftover = $check.Missing.Count + $check.Changed.Count + $check.Extra.Count
}
if ($leftover -ne 0) { Write-State 'REPAIR-FAILED' "$leftover files still differ"; return }

if ($pinnedIntent) {
  Write-State 'REPAIRED' ("junction re-created; restart the host to load it{0}" -f $shimNote)
} else {
  Write-State 'REPAIRED' ("copy restored; restart the host to load it{0}" -f $shimNote)
}

if ($Restart) {
  Restart-HostIfIdle
} else {
  Write-Line '提示:带 -Restart 运行可在 host 空闲时自动重启使其生效'
}
