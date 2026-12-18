# 璐微用量数据导出脚本 —— 在【新机 <HOST>】上运行
# 用途：把 QQ 会话日志与 token 用量缓存打包成一个 zip，拷回本机做统计。
# 运行：右键「使用 PowerShell 运行」，或在 PowerShell 里执行本文件。
$ErrorActionPreference = 'Stop'

$dsh = Join-Path $env:USERPROFILE '.dsh'
if (-not (Test-Path $dsh)) { throw "找不到 DSH 目录：$dsh" }

$stage = Join-Path $env:TEMP ("luwei-export-" + (Get-Date -Format 'yyyyMMdd-HHmmss'))
$sessOut = Join-Path $stage 'sessions'
New-Item -ItemType Directory -Path $sessOut -Force | Out-Null

# 1) 所有 qq-* 会话目录（不依赖工作目录名，C:\luwei 或别的 cwd 都能收）
$n = 0
$groups = Get-ChildItem (Join-Path $dsh 'sessions') -Directory -ErrorAction SilentlyContinue
foreach ($g in $groups) {
    $qqDirs = Get-ChildItem $g.FullName -Directory -Filter 'qq-*' -ErrorAction SilentlyContinue
    foreach ($s in $qqDirs) {
        Copy-Item $s.FullName -Destination $sessOut -Recurse -Force
        $n++
    }
}

# 2) token 用量缓存（按日聚合，成本与 token 的权威来源）
$usage = Join-Path $dsh 'storages\usage-stats-cache.json'
if (Test-Path $usage) {
    Copy-Item $usage (Join-Path $stage 'usage-stats-cache.json') -Force
} else {
    Write-Warning "未找到 usage-stats-cache.json，token 只能从会话日志逐条重算"
}

# 3) 会话缓存（标题、tokenUsage 速查）
$cacheDir = Join-Path $dsh 'storages\session_projcache\sessions'
if (Test-Path $cacheDir) {
    $cc = Join-Path $stage 'projcache'
    New-Item -ItemType Directory -Path $cc -Force | Out-Null
    Get-ChildItem $cacheDir -Filter 'qq-*.json' -ErrorAction SilentlyContinue |
        Copy-Item -Destination $cc -Force
}

# 4) 打包到桌面
$zip = Join-Path ([Environment]::GetFolderPath('Desktop')) 'luwei-usage-export.zip'
if (Test-Path $zip) { Remove-Item $zip -Force }
Compress-Archive -Path (Join-Path $stage '*') -DestinationPath $zip -CompressionLevel Optimal
Remove-Item $stage -Recurse -Force -ErrorAction SilentlyContinue

$mb = [math]::Round((Get-Item $zip).Length / 1MB, 2)
$hash = (Get-FileHash $zip -Algorithm SHA256).Hash
Write-Host ""
Write-Host "会话目录：$n 个" -ForegroundColor Green
Write-Host "导出文件：$zip"
Write-Host "大小：$mb MB"
Write-Host "SHA256：$hash"
Write-Host ""
Write-Host "把这个 zip 拷回本机（U 盘 / 网盘 / 微信文件传输），放到 D:\ds workpart\luwei-stats\import\ 下即可。" -ForegroundColor Cyan
