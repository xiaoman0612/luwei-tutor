<#
annotate.ps1 - draw red-pen grading marks on a COPY of a student's photo, and/or
cut close-up regions out of it so handwriting is actually legible.

Why a separate script: the agent can already read a picture, but QQ needs a
RASTER image with the marks baked in - an overlay the client composites does not
exist. This script is the renderer, and it deliberately has NO dependencies:
Windows PowerShell 5.1 + System.Drawing are present on every Windows box, so the
preset stays installable offline (Pillow would have needed pip + network).

WHY -Crop / -Tiles / -MarksFile EXIST (measured 2026-10-13, one picture turn):
  * The provider downsamples every request image to a hard cap of 1024 token
    cells of 42px each (@deepseek-ai/dsh-llm-deepseek). A 1966x2622 homework
    photo therefore arrives at roughly 71px/cell and the student's handwriting
    is unreadable. The only fix is to read SMALL regions: a 1400x1120 crop gets
    the full 42px/cell, and anything below 544x544 is upscaled by the provider.
    The model had to hand-write 16 throwaway crop script (crop.ps1..crop19.ps1) -
    one of those write steps alone burned 100.7s of reasoning. -Crop and -Tiles
    replace all of them with one call.
  * A generated .ps1 that contains a Chinese label in a string literal is
    mis-decoded by PowerShell 5.1 (no BOM -> ANSI), which produced
    "annotate-marks.ps1:13 char:3 ... The string is missing the terminator" and
    cost ~4 more steps. -MarksFile keeps labels in a UTF-8 JSON/text file that
    the script reads explicitly as UTF-8, so that failure mode cannot recur.

Contract:
  * NEVER writes to $Src - always renders new files.
  * Coordinates are NORMALIZED 0..1 (fractions of width/height), because the
    model estimates positions from a preview whose pixel size it cannot trust.
    In region mode (-Crop/-Tiles) they are fractions of THAT REGION.
  * Prints ONE line of JSON on stdout:
      {"ok":true,"out":...,"outs":[...],"marks":N,"warnings":[...]}
    `out`/`width`/`height`/`bytes` always describe the FIRST output, so callers
    written against the single-output contract keep working.
  * `warnings` lists what was clamped, dropped or probably wrong - read it. A
    non-empty warnings array is not an error, but it usually means the render
    does not say what you meant.

Mark syntax (one -Mark per annotation; labels must NOT contain commas):
  box   :x,y,w,h[,label][,color]          red rectangle + optional label
  circle:x,y,w,h[,label][,color]          ellipse
  tick  :x,y[,label][,color]              green tick
  cross :x,y[,label][,color]              red cross
  arrow :x1,y1,x2,y2[,label][,color]      arrow (can point at the mistake)
  line  :x1,y1,x2,y2[,label][,color]      straight line / underline
  text  :x,y,label[,color]                text label only

A label may stack into multiple lines with `\n` (backslash + n), and should carry
the reason, not just a verdict. Number the marks (1/2/3 or (1)(2)(3)) so the text
reply can say "see mark 2" instead of re-describing the position.

KEEP LABELS OUT OF THE COMMAND LINE WHEN THEY ARE NOT ASCII:
PowerShell 5.1 decodes a .ps1 that has no BOM as ANSI, so a non-ASCII label
written INSIDE a generated script is mangled before it ever runs - observed
2026-10-13 as "annotate-marks.ps1:13 char:3 ... The string is missing the
terminator" and ~4 wasted steps. Put such labels in a UTF-8 -MarksFile, or pass
short ASCII labels inline.

Examples:
  -Mark "tick:0.78,0.30"
  -Mark "box:0.10,0.83,0.55,0.09,1 a is wrong here"
  -Mark "text:0.60,0.54,2 3(1) ok  notation messy\nuse one N for all n_k"
  -Mark "arrow:0.62,0.55,0.40,0.47,missed C"
  -Grid                                   render a coordinate grid preview to locate marks
  -Tiles 2                                cut the page into 2x2 = 4 close-ups at once
  -Crop "0.05,0.30,0.45,0.25","0.5,0.3,0.45,0.25"   only these two regions
  -MarksFile marks.json                   UTF-8 side file: the safe place for Chinese labels
  -Scale 2                                magnify (rarely needed: the provider upscales below 544x544)

MarksFile format (UTF-8; either works). Write the notes in any language here -
this file is read explicitly as UTF-8, which is exactly why it is the safe place
for a Chinese label:
  {"marks":["tick:0.78,0.30","box:0.1,0.8,0.5,0.1,<note>","text:0.6,0.5,<note>"]}
  tick:0.78,0.30
  # blank lines and lines starting with # are ignored
  box:0.1,0.8,0.5,0.1,<note>
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$Src,
  [string]$Out,
  [int]$MaxWidth = 1600,
  [int]$Quality = 88,
  [string[]]$Mark = @(),
  [string]$MarksFile,
  [string[]]$Crop = @(),
  [int]$Tiles = 0,
  [double]$Scale = 1.0,
  [switch]$Grid
)

$ErrorActionPreference = 'Stop'

# Load GDI+ BEFORE anything touches a System.Drawing type: the colour constants
# just below are resolved the moment they execute, so a later Add-Type aborts with
# "Unable to find type [System.Drawing.Color]" (caught by the smoke test,
# 2026-10-13). Emit-Fail is not defined yet at this point, hence the inline reply.
try { Add-Type -AssemblyName System.Drawing }
catch {
  [Console]::Out.WriteLine(([ordered]@{ ok = $false; reason = "System.Drawing unavailable: $($_.Exception.Message)" } | ConvertTo-Json -Compress))
  exit 1
}

$INV = [Globalization.CultureInfo]::InvariantCulture
$RED = [System.Drawing.Color]::FromArgb(229, 57, 53)
$GREEN = [System.Drawing.Color]::FromArgb(46, 125, 50)
$BLUE = [System.Drawing.Color]::FromArgb(21, 101, 192)
$script:WARN = New-Object 'System.Collections.Generic.List[string]'

function Emit-Fail([string]$reason) {
  $payload = [ordered]@{ ok = $false; reason = $reason }
  [Console]::Out.WriteLine(($payload | ConvertTo-Json -Compress))
  exit 1
}
function Emit-Ok($payload) {
  [Console]::Out.WriteLine(($payload | ConvertTo-Json -Compress -Depth 6))
}
function Warn([string]$message) {
  [void]$script:WARN.Add($message)
}

function ToNum([string]$s, [double]$fallback) {
  $v = 0.0
  if ([double]::TryParse($s, [Globalization.NumberStyles]::Float, $INV, [ref]$v)) { return $v }
  return $fallback
}
function Field($parts, [int]$i) {
  if ($i -lt $parts.Count) { return $parts[$i].Trim() }
  return ''
}
function IsBlank([string]$s) { return [string]::IsNullOrWhiteSpace($s) }

function ToColor([string]$raw, [System.Drawing.Color]$fallback) {
  if (IsBlank $raw) { return $fallback }
  $hex = $raw.Trim().TrimStart('#')
  if ($hex -match '^[0-9A-Fa-f]{6}$') {
    return [System.Drawing.Color]::FromArgb(
      [Convert]::ToInt32($hex.Substring(0, 2), 16),
      [Convert]::ToInt32($hex.Substring(2, 2), 16),
      [Convert]::ToInt32($hex.Substring(4, 2), 16))
  }
  return $fallback
}

# Read marks from a UTF-8 side file. Explicitly UTF-8: PowerShell 5.1 decodes a
# .ps1 WITHOUT a BOM as ANSI, which is what mangled an inlined Chinese label into
# a parse error on 2026-10-13. A data file read with an explicit encoding has no
# such failure mode.
function Get-MarksFromFile([string]$path) {
  if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { Emit-Fail "marks file not found: $path" }
  $full = (Resolve-Path -LiteralPath $path).Path
  $utf8 = New-Object System.Text.UTF8Encoding($false)
  $text = [IO.File]::ReadAllText($full, $utf8)
  # Defensive: the reader normally consumes a BOM, but if one survives it would
  # become part of the first label (and then into a bogus mark).
  if ($text.Length -gt 0 -and [int][char]$text[0] -eq 0xFEFF) { $text = $text.Substring(1) }
  $list = New-Object 'System.Collections.Generic.List[string]'
  $trimmed = $text.Trim()
  if ($trimmed.StartsWith('{') -or $trimmed.StartsWith('[')) {
    $parsed = $null
    try { $parsed = $trimmed | ConvertFrom-Json } catch { Emit-Fail "marks file is not valid JSON: $($_.Exception.Message)" }
    $items = @()
    if ($parsed -is [System.Array]) { $items = $parsed }
    elseif ($parsed.PSObject.Properties.Name -contains 'marks') { $items = @($parsed.marks) }
    else { Emit-Fail "marks file has neither a top-level array nor a 'marks' array" }
    foreach ($item in $items) {
      if ($item -is [string]) { if (-not (IsBlank $item)) { [void]$list.Add($item.Trim()) } }
      elseif ($item -is [System.Collections.IEnumerable]) {
        # ["tick","0.78","0.30"] - join back into one -Mark string.
        [void]$list.Add((@($item) -join ','))
      }
      elseif ($item.PSObject.Properties.Name -contains 'mark') { [void]$list.Add([string]$item.mark) }
      else { Warn "marks file: skipped an entry that is neither a string nor has a 'mark' field" }
    }
    return $list
  }
  foreach ($line in ($text -split "`r?`n")) {
    $t = $line.Trim()
    if (IsBlank $t) { continue }
    if ($t.StartsWith('#')) { continue }
    [void]$list.Add($t)
  }
  return $list
}

function Draw-Label {
  param($G, [string]$Text, [single]$X, [single]$Y, $Color, [single]$PenW, [single]$FontSize, [int]$W, [int]$H, $Font)
  if (IsBlank $Text) { return }
  # U+FFFD in a label means the text arrived mis-decoded (UTF-8 bytes read as
  # ANSI - see the header note). Rendering it would bake a row of diamonds into
  # the student's picture, so say so instead of shipping it silently.
  if ($Text.IndexOf([char]0xFFFD) -ge 0) {
    Warn "a label contains U+FFFD (replacement character): it was mis-decoded before it reached this script. Keep non-ASCII labels in a UTF-8 -MarksFile, not in the command line or in a generated .ps1"
  }
  # `\n` (backslash-n, which PowerShell passes through literally) stacks the
  # label into several lines. A detailed note needs the room: one long row would
  # either run off the page or shrink the font past legibility, and the point of
  # a detailed annotation is that the student can read the reason off the image.
  # `\n` is the ONLY separator on purpose - `||` would collide with the absolute
  # value bars that show up in exactly the notes this feature exists for.
  $norm = $Text -replace '\\n', "`n"
  $lines = @($norm -split "`n" | Where-Object { $_ -ne '' })
  if ($lines.Count -eq 0) { return }
  $pad = [single]($PenW * 1.4)
  $sizes = @($lines | ForEach-Object { $G.MeasureString($_, $Font) })
  $lineH = ($sizes | Measure-Object -Property Height -Maximum).Maximum
  $textW = ($sizes | Measure-Object -Property Width -Maximum).Maximum
  $bw = [single]($textW + 2 * $pad)
  $bh = [single]($lineH * $lines.Count + $pad)
  # keep the label inside the canvas
  $lx = [single][Math]::Max(0, [Math]::Min($X, $W - $bw))
  $ly = [single][Math]::Max(0, [Math]::Min($Y, $H - $bh))
  $bg = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(238, 255, 255, 255))
  $G.FillRectangle($bg, $lx, $ly, $bw, $bh)
  $bp = New-Object System.Drawing.Pen $Color, ([single][Math]::Max(1.5, $PenW / 2))
  $G.DrawRectangle($bp, $lx, $ly, $bw, $bh)
  $tb = New-Object System.Drawing.SolidBrush $Color
  for ($i = 0; $i -lt $lines.Count; $i++) {
    $G.DrawString($lines[$i], $Font, $tb, ($lx + $pad), ($ly + $pad / 2 + $i * $lineH))
  }
  $bg.Dispose(); $bp.Dispose(); $tb.Dispose()
}

# Draw the coordinate grid the model uses to estimate normalized positions.
function Draw-Grid {
  param($G, [int]$W, [int]$H, [single]$PenW, [single]$FontSize)
  $gp = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(150, 21, 101, 192)), ([single][Math]::Max(1.0, $PenW / 3))
  $gf = New-Object System.Drawing.Font('Microsoft YaHei', $FontSize, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
  $gb = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(200, 21, 101, 192))
  for ($i = 1; $i -le 9; $i++) {
    $x = [single]($W * $i / 10.0); $y = [single]($H * $i / 10.0)
    $G.DrawLine($gp, $x, 0, $x, $H)
    $G.DrawLine($gp, 0, $y, $W, $y)
  }
  for ($i = 0; $i -le 9; $i++) {
    for ($j = 0; $j -le 9; $j++) {
      $G.DrawString("$i,$j", $gf, $gb, [single]($W * ($i + 0.02) / 10.0), [single]($H * ($j + 0.02) / 10.0))
    }
  }
  $gp.Dispose(); $gf.Dispose(); $gb.Dispose()
}

# Draw every mark. `$W`/`$H` are the canvas size the normalized coords refer to.
function Add-Marks {
  param($G, [int]$W, [int]$H, $Marks, [single]$PenW, [single]$FontSize, $Font, [single]$Unit)
  $index = 0
  $seen = New-Object 'System.Collections.Generic.HashSet[string]'
  foreach ($raw in $Marks) {
    $index++
    if (IsBlank $raw) { continue }
    if (-not $seen.Add($raw.Trim())) { Warn "mark $index is an exact duplicate of an earlier mark: $raw" }
    # Syntax is `kind:x,y,...` - the kind is set off by a COLON, the fields by
    # commas. Splitting on the comma alone leaves "tick:0.8" as the kind, which is
    # exactly the bug this guard used to hide.
    $colon = $raw.IndexOf(':')
    if ($colon -lt 0) { Emit-Fail "mark is missing its ':' separator: $raw" }
    $kind = $raw.Substring(0, $colon).Trim().ToLowerInvariant()
    $parts = @($kind) + $raw.Substring($colon + 1).Split(',')

    # Expected field counts per kind (index 0 is the kind itself).
    $maxFields = @{ box = 7; circle = 7; arrow = 7; line = 7; tick = 5; cross = 5; text = 4 }
    if ($maxFields.ContainsKey($kind) -and $parts.Count -gt $maxFields[$kind]) {
      Warn "mark $index ($kind) has $($parts.Count - 1) comma-separated fields, more than $($maxFields[$kind] - 1) expected - a comma INSIDE the label splits it; use a full-width comma (U+FF0C) or a space inside labels"
    }
    $coords = @()
    switch ($kind) {
      'box' { $coords = @(1, 2, 3, 4) }
      'circle' { $coords = @(1, 2, 3, 4) }
      'arrow' { $coords = @(1, 2, 3, 4) }
      'line' { $coords = @(1, 2, 3, 4) }
      'tick' { $coords = @(1, 2) }
      'cross' { $coords = @(1, 2) }
      'text' { $coords = @(1, 2) }
      default { Emit-Fail "unknown mark kind: $kind (expected box|circle|tick|cross|arrow|line|text)" }
    }
    foreach ($i in $coords) {
      $value = Field $parts $i
      if (IsBlank $value) { Warn "mark $index ($kind) is missing coordinate #$i, treated as 0" ; continue }
      $n = ToNum $value 0
      if ($n -lt 0 -or $n -gt 1) {
        Warn "mark $index ($kind) coordinate #$i = $value is outside the page (0..1) and was clamped"
      }
    }
    if (($kind -eq 'box' -or $kind -eq 'circle')) {
      $bw0 = ToNum (Field $parts 3) 0.2; $bh0 = ToNum (Field $parts 4) 0.05
      if ($bw0 -lt 0.002 -or $bh0 -lt 0.002) { Warn "mark $index ($kind) is thinner than 0.2% of the image - it will be invisible; widen it" }
      if ($bw0 -gt 0.9 -or $bh0 -gt 0.9) { Warn "mark $index ($kind) covers almost the whole page - a box that big points at nothing; tighten it" }
    }

    function PXc([string]$s, [int]$size) { return [single]([Math]::Min([Math]::Max((ToNum $s 0), 0.0), 1.0) * $size) }

    switch ($kind) {
      'box' {
        $x = PXc (Field $parts 1) $W; $y = PXc (Field $parts 2) $H
        $bw2 = PXc (Field $parts 3) $W; $bh2 = PXc (Field $parts 4) $H
        $c = ToColor (Field $parts 6) $RED
        $fill = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(34, $c))
        $pen = New-Object System.Drawing.Pen $c, $PenW
        $G.FillRectangle($fill, $x, $y, $bw2, $bh2)
        $G.DrawRectangle($pen, $x, $y, $bw2, $bh2)
        Draw-Label $G (Field $parts 5) $x ([single]($y - $FontSize * 1.35)) $c $PenW $FontSize $W $H $Font
        $fill.Dispose(); $pen.Dispose()
      }
      'circle' {
        $x = PXc (Field $parts 1) $W; $y = PXc (Field $parts 2) $H
        $bw2 = PXc (Field $parts 3) $W; $bh2 = PXc (Field $parts 4) $H
        $c = ToColor (Field $parts 6) $RED
        $fill = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(30, $c))
        $pen = New-Object System.Drawing.Pen $c, $PenW
        $G.FillEllipse($fill, $x, $y, $bw2, $bh2)
        $G.DrawEllipse($pen, $x, $y, $bw2, $bh2)
        Draw-Label $G (Field $parts 5) $x ([single]($y - $FontSize * 1.35)) $c $PenW $FontSize $W $H $Font
        $fill.Dispose(); $pen.Dispose()
      }
      'tick' {
        $x = PXc (Field $parts 1) $W; $y = PXc (Field $parts 2) $H
        $c = ToColor (Field $parts 4) $GREEN
        $pen = New-Object System.Drawing.Pen $c, ([single]($PenW * 1.3))
        $pen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round; $pen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
        $s = [single]($Unit * 0.035)
        $G.DrawLines($pen, [System.Drawing.PointF[]]@(
            (New-Object System.Drawing.PointF($x, $y)),
            (New-Object System.Drawing.PointF(($x + $s * 0.45), ($y + $s * 0.75))),
            (New-Object System.Drawing.PointF(($x + $s * 1.25), ($y - $s * 0.6)))))
        Draw-Label $G (Field $parts 3) ([single]($x + $s * 1.4)) ([single]($y - $s)) $c $PenW $FontSize $W $H $Font
        $pen.Dispose()
      }
      'cross' {
        $x = PXc (Field $parts 1) $W; $y = PXc (Field $parts 2) $H
        $c = ToColor (Field $parts 4) $RED
        $pen = New-Object System.Drawing.Pen $c, ([single]($PenW * 1.3))
        $pen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round; $pen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
        $s = [single]($Unit * 0.028)
        $G.DrawLine($pen, $x, $y, ($x + $s), ($y + $s))
        $G.DrawLine($pen, ($x + $s), $y, $x, ($y + $s))
        Draw-Label $G (Field $parts 3) ([single]($x + $s * 1.4)) $y $c $PenW $FontSize $W $H $Font
        $pen.Dispose()
      }
      'arrow' {
        $x1 = PXc (Field $parts 1) $W; $y1 = PXc (Field $parts 2) $H
        $x2 = PXc (Field $parts 3) $W; $y2 = PXc (Field $parts 4) $H
        $c = ToColor (Field $parts 6) $RED
        $pen = New-Object System.Drawing.Pen $c, $PenW
        $pen.EndCap = [System.Drawing.Drawing2D.LineCap]::ArrowAnchor
        $G.DrawLine($pen, $x1, $y1, $x2, $y2)
        Draw-Label $G (Field $parts 5) $x1 ([single]($y1 - $FontSize * 1.35)) $c $PenW $FontSize $W $H $Font
        $pen.Dispose()
      }
      'line' {
        $x1 = PXc (Field $parts 1) $W; $y1 = PXc (Field $parts 2) $H
        $x2 = PXc (Field $parts 3) $W; $y2 = PXc (Field $parts 4) $H
        $c = ToColor (Field $parts 6) $BLUE
        $pen = New-Object System.Drawing.Pen $c, $PenW
        $G.DrawLine($pen, $x1, $y1, $x2, $y2)
        Draw-Label $G (Field $parts 5) $x1 ([single]($y1 - $FontSize * 1.35)) $c $PenW $FontSize $W $H $Font
        $pen.Dispose()
      }
      'text' {
        $x = PXc (Field $parts 1) $W; $y = PXc (Field $parts 2) $H
        Draw-Label $G (Field $parts 3) $x $y (ToColor (Field $parts 4) $RED) $PenW $FontSize $W $H $Font
      }
    }
  }
}

# --- input validation ----------------------------------------------------------
# (System.Drawing was loaded at the top of the script, before the colour constants.)
if (-not (Test-Path -LiteralPath $Src -PathType Leaf)) { Emit-Fail "source not found: $Src" }

$marks = New-Object 'System.Collections.Generic.List[string]'
foreach ($m in $Mark) { if (-not (IsBlank $m)) { [void]$marks.Add($m.Trim()) } }
if (-not (IsBlank $MarksFile)) {
  foreach ($m in (Get-MarksFromFile $MarksFile)) { [void]$marks.Add($m) }
}

# Normalized regions: -Crop wins over -Tiles when both are given.
$regions = New-Object 'System.Collections.Generic.List[object]'
if ($Crop.Count -gt 0) {
  $ci = 0
  foreach ($spec in $Crop) {
    $ci++
    if (IsBlank $spec) { continue }
    $f = $spec.Split(',')
    if ($f.Count -lt 4) { Emit-Fail "crop $ci needs 4 numbers 'x,y,w,h' (normalized 0..1), got: $spec" }
    $cx = ToNum (Field $f 0) -1; $cy = ToNum (Field $f 1) -1
    $cw = ToNum (Field $f 2) -1; $ch = ToNum (Field $f 3) -1
    if ($cw -le 0 -or $ch -le 0) { Emit-Fail "crop $ci has a non-positive size: $spec" }
    if ($cx -lt 0 -or $cy -lt 0 -or ($cx + $cw) -gt 1.0001 -or ($cy + $ch) -gt 1.0001) {
      Warn "crop $ci extends past the page and was clamped to it: $spec"
    }
    [void]$regions.Add([ordered]@{ x = [Math]::Max(0.0, $cx); y = [Math]::Max(0.0, $cy); w = $cw; h = $ch; tag = "crop$ci" })
  }
}
elseif ($Tiles -gt 0) {
  if ($Tiles -gt 4) { Warn "-Tiles $Tiles produces $($Tiles * $Tiles) images; 2 or 3 is usually enough and each extra read_image costs seconds" }
  for ($r = 0; $r -lt $Tiles; $r++) {
    for ($c = 0; $c -lt $Tiles; $c++) {
      [void]$regions.Add([ordered]@{
          x = $c / [double]$Tiles; y = $r / [double]$Tiles
          w = 1.0 / $Tiles; h = 1.0 / $Tiles
          tag = "tile$($r + 1)$($c + 1)"
        })
    }
  }
}
if ($regions.Count -gt 1 -and $marks.Count -gt 0) {
  Warn "the same $($marks.Count) mark(s) will be drawn on all $($regions.Count) regions; marks are normalized to each region, so use -Crop (one region per call) for annotated zooms"
}
if ($Grid -and $marks.Count -gt 0) {
  Warn "grid lines and grading marks are in the same image; render the grid as its own preview (-Grid without -Mark) and ship the marked version without -Grid"
}

# --- render --------------------------------------------------------------------
# NOTE: the loaded bitmap is $srcImg, NOT $src - PowerShell variable names are
# case-insensitive, so a local $src would BE the mandatory -Src parameter and
# clear it (that bug shipped once and made every render fail with
# "Cannot bind argument to parameter 'LiteralPath' because it is an empty string").
$srcImg = $null
$outputs = New-Object 'System.Collections.Generic.List[object]'
try {
  $srcImg = [System.Drawing.Image]::FromFile((Resolve-Path -LiteralPath $Src).Path)
  $sw = $srcImg.Width; $sh = $srcImg.Height
  $srcBase = [IO.Path]::GetFileNameWithoutExtension($Src)
  $srcDir = Split-Path -Parent (Resolve-Path -LiteralPath $Src).Path

  $jobs = New-Object 'System.Collections.Generic.List[object]'
  if ($regions.Count -eq 0) {
    [void]$jobs.Add([ordered]@{ rect = $null; tag = $null })
  }
  else {
    foreach ($region in $regions) { [void]$jobs.Add($region) }
  }

  $jobIndex = 0
  foreach ($job in $jobs) {
    $jobIndex++
    $rectX = 0; $rectY = 0; $rectW = $sw; $rectH = $sh
    if ($null -ne $job.x) {
      $rectX = [int][Math]::Round($job.x * $sw)
      $rectY = [int][Math]::Round($job.y * $sh)
      $rectW = [int][Math]::Round($job.w * $sw)
      $rectH = [int][Math]::Round($job.h * $sh)
      if ($rectX + $rectW -gt $sw) { $rectW = $sw - $rectX }
      if ($rectY + $rectH -gt $sh) { $rectH = $sh - $rectY }
      if ($rectW -lt 8 -or $rectH -lt 8) { Emit-Fail "region $($job.tag) is smaller than 8x8 pixels after clamping; check the normalized numbers" }
    }

    # Scale DOWN only, so the request stays inside the provider's image budget;
    # -Scale can magnify a small crop (usually unnecessary - the provider already
    # upscales anything below 544x544).
    # NOTE: the working factor is $zoom, not $scale - PowerShell variable names are
    # case-insensitive, so `$scale = $scale * $Scale` would square the downscale
    # factor (a 1966px page came out 1302px instead of 1600px before this rename).
    $zoom = 1.0
    if ($MaxWidth -gt 0 -and $rectW -gt $MaxWidth) { $zoom = $MaxWidth / [double]$rectW }
    $zoom = $zoom * $Scale
    $w = [Math]::Max(1, [int][Math]::Round($rectW * $zoom))
    $h = [Math]::Max(1, [int][Math]::Round($rectH * $zoom))

    $bmp = New-Object System.Drawing.Bitmap($w, $h)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    try {
      $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
      $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
      $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
      $srcRect = New-Object System.Drawing.Rectangle($rectX, $rectY, $rectW, $rectH)
      $dstRect = New-Object System.Drawing.Rectangle(0, 0, $w, $h)
      $g.DrawImage($srcImg, $dstRect, $srcRect, [System.Drawing.GraphicsUnit]::Pixel)

      $unit = [Math]::Min($w, $h)
      $penW = [float][Math]::Max(3.0, [Math]::Round($unit * 0.0065))
      $fontSize = [float][Math]::Max(16.0, [Math]::Round($unit * 0.023))
      $font = New-Object System.Drawing.Font('Microsoft YaHei', $fontSize, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
      try {
        if ($Grid) { Draw-Grid $g $w $h $penW ([float][Math]::Max(14.0, [Math]::Round($unit * 0.018))) }
        if ($marks.Count -gt 0) { Add-Marks $g $w $h $marks $penW $fontSize $font ([single]$unit) }
      }
      finally { $font.Dispose() }
    }
    finally { $g.Dispose() }

    # Output path.
    $outPath = $null
    if (-not (IsBlank $Out)) {
      if ($jobs.Count -eq 1) { $outPath = [IO.Path]::GetFullPath($Out) }
      else {
        $ext = [IO.Path]::GetExtension($Out)
        if (IsBlank $ext) { $ext = '.jpg' }
        $stem = [IO.Path]::GetFullPath($Out).Substring(0, [IO.Path]::GetFullPath($Out).Length - $ext.Length)
        $outPath = "$stem-$jobIndex$ext"
      }
    }
    else {
      $ext = if ($Grid) { '.png' } else { '.jpg' }
      if ($jobs.Count -eq 1) { $outPath = Join-Path $srcDir "$srcBase-annotated$ext" }
      else { $outPath = Join-Path $srcDir "$srcBase-$($job.tag)$ext" }
    }
    $outDir = Split-Path -Parent $outPath
    if ($outDir -and -not (Test-Path -LiteralPath $outDir)) { New-Item -ItemType Directory -Force -Path $outDir | Out-Null }

    $isPng = $outPath.ToLowerInvariant().EndsWith('.png')
    if ($isPng) {
      $bmp.Save($outPath, [System.Drawing.Imaging.ImageFormat]::Png)
    }
    else {
      $codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' } | Select-Object -First 1
      $ep = New-Object System.Drawing.Imaging.EncoderParameters(1)
      $ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, [int64]$Quality)
      $bmp.Save($outPath, $codec, $ep)
      $ep.Dispose()
    }
    $bmp.Dispose()

    [void]$outputs.Add([ordered]@{
        path   = $outPath
        width  = $w
        height = $h
        bytes  = (Get-Item -LiteralPath $outPath).Length
      })
  }

  if ($outputs.Count -eq 0) { Emit-Fail 'nothing was rendered' }
  $first = $outputs[0]
  Emit-Ok ([ordered]@{
      ok       = $true
      out      = $first.path
      width    = $first.width
      height   = $first.height
      bytes    = $first.bytes
      outs     = $outputs
      marks    = $marks.Count
      regions  = $jobs.Count
      grid     = [bool]$Grid
      warnings = @($script:WARN)
    })
}
catch {
  Emit-Fail $_.Exception.Message
}
finally {
  if ($srcImg) { $srcImg.Dispose() }
}
