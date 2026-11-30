# Generates the EventSnap PWA / home-screen icon set.
# No build step: the PNGs are committed. Re-run after changing the mark:
#   powershell -File tools/generate-icons.ps1

Add-Type -AssemblyName System.Drawing

$root = Split-Path -Parent $PSScriptRoot
$ink = [System.Drawing.ColorTranslator]::FromHtml('#0f172a')
$accent = [System.Drawing.ColorTranslator]::FromHtml('#34d399')

function New-RoundedPath {
    param([float]$X, [float]$Y, [float]$W, [float]$H, [float]$R)

    $path = New-Object System.Drawing.Drawing2D.GraphicsPath
    $d = $R * 2
    $path.AddArc($X, $Y, $d, $d, 180, 90)
    $path.AddArc($X + $W - $d, $Y, $d, $d, 270, 90)
    $path.AddArc($X + $W - $d, $Y + $H - $d, $d, $d, 0, 90)
    $path.AddArc($X, $Y + $H - $d, $d, $d, 90, 90)
    $path.CloseFigure()
    return $path
}

function New-EventSnapIcon {
    param(
        [int]$Size,
        [string]$FilePath,
        [switch]$Maskable,
        [switch]$FullBleed
    )

    $bmp = New-Object System.Drawing.Bitmap($Size, $Size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $g.Clear([System.Drawing.Color]::Transparent)

    $bgBrush = New-Object System.Drawing.SolidBrush($ink)
    if ($Maskable -or $FullBleed) {
        $g.FillRectangle($bgBrush, 0, 0, $Size, $Size)
    } else {
        $tile = New-RoundedPath 0 0 $Size $Size ([float]($Size * 0.22))
        $g.FillPath($bgBrush, $tile)
        $tile.Dispose()
    }
    $bgBrush.Dispose()

    $pen = New-Object System.Drawing.Pen($accent, [float]($Size * 0.058))
    $pen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
    $pen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
    $pen.LineJoin = [System.Drawing.Drawing2D.LineJoin]::Round

    # Calendar body, centred with room for the rings.
    $bodyW = $Size * 0.56
    $bodyH = $Size * 0.47
    $bodyX = ($Size - $bodyW) / 2
    $bodyY = $Size * 0.33
    $body = New-RoundedPath $bodyX $bodyY $bodyW $bodyH ([float]($Size * 0.10))
    $g.DrawPath($pen, $body)
    $body.Dispose()

    # Header rule.
    $g.DrawLine($pen, [float]$bodyX, [float]($bodyY + $bodyH * 0.26), [float]($bodyX + $bodyW), [float]($bodyY + $bodyH * 0.26))

    # Binding rings.
    $ringTop = $bodyY - $Size * 0.07
    $ringBottom = $bodyY + $Size * 0.05
    $ringLeft = $bodyX + $bodyW * 0.27
    $ringRight = $bodyX + $bodyW * 0.73
    $g.DrawLine($pen, [float]$ringLeft, [float]$ringTop, [float]$ringLeft, [float]$ringBottom)
    $g.DrawLine($pen, [float]$ringRight, [float]$ringTop, [float]$ringRight, [float]$ringBottom)

    # Plus mark inside the calendar.
    $cx = $Size / 2
    $cy = $bodyY + $bodyH * 0.64
    $arm = $Size * 0.072
    $g.DrawLine($pen, [float]($cx - $arm), [float]$cy, [float]($cx + $arm), [float]$cy)
    $g.DrawLine($pen, [float]$cx, [float]($cy - $arm), [float]$cx, [float]($cy + $arm))

    $bmp.Save($FilePath, [System.Drawing.Imaging.ImageFormat]::Png)
    $pen.Dispose()
    $g.Dispose()
    $bmp.Dispose()
}

New-EventSnapIcon -Size 192 -FilePath (Join-Path $root 'icon-192.png')
New-EventSnapIcon -Size 512 -FilePath (Join-Path $root 'icon-512.png')
New-EventSnapIcon -Size 512 -FilePath (Join-Path $root 'icon-512-maskable.png') -Maskable
New-EventSnapIcon -Size 180 -FilePath (Join-Path $root 'apple-touch-icon.png') -FullBleed
New-EventSnapIcon -Size 32 -FilePath (Join-Path $root 'favicon-32.png')

Write-Output 'Generated icon-192.png, icon-512.png, icon-512-maskable.png, apple-touch-icon.png, favicon-32.png'
