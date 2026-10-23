# Tests for advanced-math-tutoring/scripts/annotate.ps1 (the red-pen renderer).
#
# What this protects, with the incident it comes from:
#   * -MarksFile: PowerShell 5.1 decodes a BOM-less .ps1 as ANSI, so a Chinese
#     label inlined in a generated script was mangled into a parse error
#     ("annotate-marks.ps1:13 char:3 ... The string is missing the terminator",
#     2026-10-13) and cost ~4 steps. A UTF-8 side file must round-trip exactly.
#   * -Crop/-Tiles: the provider downsamples every request image to 1024 cells of
#     42px, so a full 1966x2622 page arrives too coarse to read handwriting. The
#     model hand-wrote 16 crop scripts (crop.ps1..crop19.ps1) to work around it -
#     one write step alone was 100.7s of reasoning. The built-in region mode must
#     produce close-ups in ONE call, each small enough not to be downsampled.
#   * warnings: persona tells the model to read a `warnings` array.
#   * backward compatibility: `out`/`width`/`height`/`bytes` still describe the
#     first output, so callers written against the old single-output JSON work.
#
# Run: powershell -NoProfile -ExecutionPolicy Bypass -File test-annotate.ps1
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$script = Join-Path $PSScriptRoot 'advanced-math-tutoring\scripts\annotate.ps1'
$psExe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
if (-not (Test-Path -LiteralPath $script)) { Write-Output "RESULT: FAIL - script not found: $script"; exit 1 }

$pass = 0
$fail = 0
function Check([string]$name, $actual, $expected) {
  $a = $actual | ConvertTo-Json -Compress -Depth 4
  $e = $expected | ConvertTo-Json -Compress -Depth 4
  if ($a -eq $e) { $script:pass++; Write-Output "ok   $name" }
  else { $script:fail++; Write-Output "FAIL $name`n       expected $e`n       actual   $a" }
}
function CheckTrue([string]$name, $actual) { Check $name ([bool]$actual) $true }

$tmp = Join-Path $env:TEMP ('annotate-test-' + [Guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Force -Path $tmp | Out-Null

# A source page roughly like a photographed worksheet: mostly empty, with dark
# "handwriting" bands the renderer has to preserve through crop + scale.
$srcPath = Join-Path $tmp 'hw.jpg'
$pageW = 1966; $pageH = 2622
$bmp = New-Object System.Drawing.Bitmap($pageW, $pageH)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.Clear([System.Drawing.Color]::White)
$ink = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(20, 30, 40)), 4
$font = New-Object System.Drawing.Font('Microsoft YaHei', 40, [System.Drawing.FontStyle]::Regular, [System.Drawing.GraphicsUnit]::Pixel)
$brush = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(20, 30, 40))
for ($row = 0; $row -lt 18; $row++) {
  $y = 120 + $row * 130
  $g.DrawLine($ink, 120, $y, 900, $y)
  $g.DrawString("Q$($row + 1)  3(1) conclusion ok", $font, $brush, 120, ($y + 8))
}
$g.Dispose(); $font.Dispose(); $brush.Dispose(); $ink.Dispose()
$bmp.Save($srcPath, [System.Drawing.Imaging.ImageFormat]::Jpeg)
$bmp.Dispose()

function Invoke-Annotate([string[]]$ArgList) {
  # Built as a -Command line, not -File: powershell.exe -File cannot bind TWO
  # values to one array parameter (the second token goes positional and is
  # rejected by -MaxWidth), and -Command is how the agent actually calls this
  # script. An element that already starts with a quote is inserted verbatim, so
  # an array argument is written as "'0.1,0.1,0.2,0.2','0.5,0.5,0.2,0.2'".
  $quoted = foreach ($a in $ArgList) {
    if ($a.StartsWith('-')) { $a }              # parameter name / switch: never quote
    elseif ($a.StartsWith("'")) { $a }          # pre-quoted array argument
    else { "'" + ($a -replace "'", "''") + "'" }
  }
  $cmd = "& '$script' " + ($quoted -join ' ')
  $stdout = & $psExe -NoProfile -ExecutionPolicy Bypass -Command $cmd 2>$null
  $code = $LASTEXITCODE
  $line = @($stdout | Where-Object { $_ -match '^\s*\{' } | Select-Object -Last 1)
  $json = $null
  if ($line.Count -gt 0) { try { $json = $line[0] | ConvertFrom-Json } catch { $json = $null } }
  # Normalize: a missing property must mean "none", not $null (an assertion like
  # @($json.warnings).Count would then report 1), and indexing outs must not throw
  # under $ErrorActionPreference='Stop' when the script printed nothing parseable.
  if ($null -eq $json) {
    $json = [pscustomobject]@{ ok = $false; reason = 'no JSON on stdout'; out = ''; width = -1; height = -1; bytes = -1; marks = -1; regions = -1; grid = $false; outs = @(); warnings = @() }
  }
  foreach ($name in 'outs', 'warnings') {
    if (-not ($json.PSObject.Properties.Name -contains $name) -or $null -eq $json.$name) {
      $json | Add-Member -NotePropertyName $name -NotePropertyValue @() -Force
    }
  }
  return [pscustomobject]@{ json = $json; code = $code }
}
function Write-Utf8NoBom([string]$path, [string]$text) {
  [IO.File]::WriteAllText($path, $text, (New-Object System.Text.UTF8Encoding($false)))
}

try {
  Write-Output '--- full page, unchanged contract ---'
  $r = Invoke-Annotate @('-Src', $srcPath, '-Out', (Join-Path $tmp 'plain.jpg'))
  Check 'ok=true' $r.json.ok $true
  Check 'exit code 0' $r.code 0
  CheckTrue 'out points at the requested file' ($r.json.out -eq (Join-Path $tmp 'plain.jpg'))
  Check 'width capped at MaxWidth' $r.json.width 1600
  Check 'height scaled with the page' $r.json.height 2134
  CheckTrue 'bytes reported' ($r.json.bytes -gt 0)
  CheckTrue 'single output listed in outs' ($r.json.outs.Count -eq 1)
  Check 'no warnings for a clean render' @($r.json.warnings).Count 0
  CheckTrue 'source file untouched' ((Get-Item -LiteralPath $srcPath).Length -gt 0)

  Write-Output '--- -Grid preview ---'
  $r = Invoke-Annotate @('-Src', $srcPath, '-Out', (Join-Path $tmp 'grid.png'), '-Grid')
  Check 'grid render ok' $r.json.ok $true
  CheckTrue 'grid preview is a png' ($r.json.out -like '*.png')
  Check 'grid flag echoed' $r.json.grid $true

  Write-Output '--- -Tiles: legible close-ups in ONE call ---'
  $r = Invoke-Annotate @('-Src', $srcPath, '-Tiles', '2')
  Check 'tiles render ok' $r.json.ok $true
  Check 'four tiles' @($r.json.outs).Count 4
  $paths = @($r.json.outs | ForEach-Object { $_.path })
  CheckTrue 'first tile named hw-tile11.jpg' ($paths[0] -like '*hw-tile11.jpg')
  CheckTrue 'last tile named hw-tile22.jpg' ($paths[3] -like '*hw-tile22.jpg')
  $allSmall = $true; $allExist = $true; $maxCells = 0
  foreach ($o in $r.json.outs) {
    if (-not (Test-Path -LiteralPath $o.path)) { $allExist = $false }
    # 42px per token cell, 1024 cells per image = 1.8M pixels: stay under it or
    # the provider downsamples the tile and the close-up was pointless.
    if (($o.width * $o.height) -gt 1806336) { $allSmall = $false }
    $maxCells = [Math]::Max($maxCells, [Math]::Ceiling(($o.width / 42.0) * ($o.height / 42.0)))
  }
  CheckTrue 'every tile exists on disk' $allExist
  CheckTrue 'every tile stays inside the provider image budget' $allSmall
  CheckTrue ("tile cells <= 1024 (max $maxCells)") ($maxCells -le 1024)
  CheckTrue 'tile is wider than half the page (downscaling was skipped)' ($r.json.outs[0].width -gt 900)

  Write-Output '--- -Crop: only the regions asked for ---'
  $r = Invoke-Annotate @('-Src', $srcPath, '-Crop', '0.05,0.30,0.40,0.20', '-Out', (Join-Path $tmp 'one.jpg'))
  Check 'single crop ok' $r.json.ok $true
  Check 'single crop keeps the exact -Out path' $r.json.out (Join-Path $tmp 'one.jpg')
  Check 'single crop reported as one region' $r.json.regions 1
  $r = Invoke-Annotate @('-Src', $srcPath, '-Crop', "'0.0,0.0,0.5,0.5','0.5,0.5,0.5,0.5'", '-Out', (Join-Path $tmp 'two.jpg'))
  Check 'two crops ok' $r.json.ok $true
  Check 'two outputs' @($r.json.outs).Count 2
  CheckTrue 'derived name for the first region' ($r.json.outs[0].path -like '*two-1.jpg')
  CheckTrue 'derived name for the second region' ($r.json.outs[1].path -like '*two-2.jpg')

  Write-Output '--- crop warning: past the edge ---'
  $r = Invoke-Annotate @('-Src', $srcPath, '-Crop', '0.8,0.8,0.5,0.5', '-Out', (Join-Path $tmp 'clamp.jpg'))
  Check 'out-of-page crop still renders' $r.json.ok $true
  CheckTrue 'warned about clamping' (@($r.json.warnings) -join ' ' -match 'past the page')
  CheckTrue 'clamped crop stays inside the source (no black band)' ($r.json.width -le [Math]::Round(0.2 * $pageW) + 1)

  Write-Output '--- -MarksFile: UTF-8 labels must round-trip ---'
  # The Chinese labels are built from code points ON PURPOSE: this test file must
  # stay pure ASCII, because PowerShell 5.1 decodes a BOM-less .ps1 as ANSI - the
  # very trap the -MarksFile feature exists to avoid. Writing them literally here
  # would reproduce the 2026-10-13 "string is missing the terminator" failure in
  # the test itself.
  function Zh([int[]]$codes) { -join ($codes | ForEach-Object { [char]$_ }) }
  $label1 = '1 a ' + (Zh 0x53D6, 0x9519) + ' ' + (Zh 0x4E86)                                     # "1 a 取错 了"
  $label2 = '2 ' + (Zh 0x7ED3, 0x8BBA, 0x5BF9) + ' ' + (Zh 0x8BB0, 0x53F7, 0x4E71) + '\n' + (Zh 0x628A) + ' n_k ' + (Zh 0x53BB, 0x6389)  # "2 结论对 记号乱\n把 n_k 去掉"
  $marksJson = Join-Path $tmp 'marks.json'
  Write-Utf8NoBom $marksJson ('{"marks":["tick:0.20,0.08","box:0.05,0.60,0.50,0.06,' + $label1 + '","text:0.55,0.70,' + $label2 + '"]}')
  $r = Invoke-Annotate @('-Src', $srcPath, '-Out', (Join-Path $tmp 'marked.jpg'), '-MarksFile', $marksJson)
  Check 'marks file render ok' $r.json.ok $true
  Check 'three marks parsed from JSON' $r.json.marks 3
  Check 'no warnings: the UTF-8 labels survived' @($r.json.warnings).Count 0
  $markedBytes = (Get-Item -LiteralPath (Join-Path $tmp 'marked.jpg')).Length
  $plainBytes = (Get-Item -LiteralPath (Join-Path $tmp 'plain.jpg')).Length
  CheckTrue 'marked image differs from the unmarked one' ($markedBytes -ne $plainBytes)
  CheckTrue 'no replacement character in the rendered labels' (@($r.json.warnings) -join ' ' -notmatch 'U\+FFFD')

  Write-Output '--- -MarksFile: line format, comments, blank lines ---'
  $marksTxt = Join-Path $tmp 'marks.txt'
  Write-Utf8NoBom $marksTxt "# notes`r`n`r`ntick:0.30,0.10`r`nbox:0.05,0.62,0.40,0.05,3 wrong sign`r`n"
  $r = Invoke-Annotate @('-Src', $srcPath, '-Out', (Join-Path $tmp 'marked2.jpg'), '-MarksFile', $marksTxt)
  Check 'line-format marks ok' $r.json.ok $true
  Check 'comments and blanks skipped' $r.json.marks 2

  Write-Output '--- warnings the model is told to read ---'
  $badMarks = Join-Path $tmp 'bad.json'
  $fffd = [char]0xFFFD
  Write-Utf8NoBom $badMarks ("{`"marks`":[`"box:0.1,0.1,0.5,0.1,note,with,commas`",`"tick:1.4,0.2`",`"tick:0.5,0.5`",`"tick:0.5,0.5`",`"box:0.2,0.2,1.2,0.9,big`",`"text:0.5,0.9,mojibake $fffd here`"]}")
  $r = Invoke-Annotate @('-Src', $srcPath, '-Out', (Join-Path $tmp 'bad.jpg'), '-MarksFile', $badMarks)
  $warnText = @($r.json.warnings) -join ' | '
  Check 'a messy mark list still renders' $r.json.ok $true
  CheckTrue 'warns that a comma split the label' ($warnText -match 'comma INSIDE the label')
  CheckTrue 'warns about a coordinate outside the page' ($warnText -match 'outside the page')
  CheckTrue 'warns about an exact duplicate mark' ($warnText -match 'duplicate')
  CheckTrue 'warns about an oversized box' ($warnText -match 'almost the whole page')
  CheckTrue 'warns about a mis-decoded label' ($warnText -match 'U\+FFFD')

  Write-Output '--- grid + marks in one image is flagged ---'
  $r = Invoke-Annotate @('-Src', $srcPath, '-Out', (Join-Path $tmp 'both.png'), '-Grid', '-MarksFile', $marksJson)
  Check 'grid+marks renders' $r.json.ok $true
  CheckTrue 'warned that the grid would ship on the grading image' ((@($r.json.warnings) -join ' ') -match 'grid lines and grading marks')

  Write-Output '--- marks are normalized to the region, not the page ---'
  $zoom = Join-Path $tmp 'zoom.json'
  Write-Utf8NoBom $zoom '{"marks":["box:0.02,0.02,0.60,0.06,1 this row"]}'
  $r = Invoke-Annotate @('-Src', $srcPath, '-Crop', '0.05,0.30,0.40,0.20', '-Out', (Join-Path $tmp 'zoom.jpg'), '-MarksFile', $zoom)
  Check 'annotated crop renders' $r.json.ok $true
  Check 'no warnings for a well-placed region mark' @($r.json.warnings).Count 0
  CheckTrue 'crop is not downsampled (stays at native width)' ($r.json.width -eq [Math]::Round(0.40 * $pageW))

  Write-Output '--- -Scale magnifies a small crop ---'
  $r = Invoke-Annotate @('-Src', $srcPath, '-Crop', '0.10,0.10,0.10,0.10', '-Scale', '2', '-Out', (Join-Path $tmp 'scaled.jpg'))
  Check 'scaled crop ok' $r.json.ok $true
  # The script rounds the region's native pixel size first, then applies -Scale:
  # round(0.10 * 1966) = 197, and 197 * 2 = 394 (rounding the product instead
  # would give 393).
  Check 'scale 2 doubles the native crop width' $r.json.width (2 * [Math]::Round(0.10 * $pageW))

  Write-Output '--- failure paths stay machine-readable ---'
  $r = Invoke-Annotate @('-Src', (Join-Path $tmp 'nope.jpg'))
  Check 'missing source reports ok=false' $r.json.ok $false
  Check 'missing source exits 1' $r.code 1
  CheckTrue 'reason names the missing file' ($r.json.reason -match 'source not found')
  $r = Invoke-Annotate @('-Src', $srcPath, '-Mark', 'nocolon', '-Out', (Join-Path $tmp 'x.jpg'))
  Check 'mark without a colon is rejected' $r.json.ok $false
  CheckTrue 'reason explains the colon' ($r.json.reason -match 'missing its')
  $r = Invoke-Annotate @('-Src', $srcPath, '-Mark', 'blob:1,2', '-Out', (Join-Path $tmp 'x.jpg'))
  Check 'unknown mark kind is rejected' $r.json.ok $false
  CheckTrue 'reason lists the known kinds' ($r.json.reason -match 'box\|circle')
  $r = Invoke-Annotate @('-Src', $srcPath, '-Crop', '0.1,0.1', '-Out', (Join-Path $tmp 'x.jpg'))
  Check 'crop with too few numbers is rejected' $r.json.ok $false
  $r = Invoke-Annotate @('-Src', $srcPath, '-Crop', '0.1,0.1,0,0.2', '-Out', (Join-Path $tmp 'x.jpg'))
  Check 'zero-size crop is rejected' $r.json.ok $false
  $r = Invoke-Annotate @('-Src', $srcPath, '-MarksFile', (Join-Path $tmp 'missing.json'), '-Out', (Join-Path $tmp 'x.jpg'))
  Check 'missing marks file is rejected' $r.json.ok $false
  CheckTrue 'reason names the marks file' ($r.json.reason -match 'marks file not found')
}
finally {
  Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
}

Write-Output ''
Write-Output ("{0} passed, {1} failed" -f $pass, $fail)
if ($fail -gt 0) { exit 1 } else { exit 0 }
