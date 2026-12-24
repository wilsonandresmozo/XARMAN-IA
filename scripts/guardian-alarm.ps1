param(
  [switch]$RenderTest,
  [string]$Out = ''
)

# XARMAN - Alarma a pantalla completa del modo guardian (esfera roja gigante).
# La ventana no se puede minimizar ni cerrar desde el PC; el servidor la termina
# cuando se autoriza desde el celular (o si el proceso padre desaparece).
$ErrorActionPreference = 'Stop'

Add-Type -AssemblyName PresentationFramework
Add-Type -AssemblyName PresentationCore
Add-Type -AssemblyName WindowsBase
Add-Type -AssemblyName System.Xaml

$refs = @([System.Uri].Assembly.Location, [System.Linq.Enumerable].Assembly.Location)
foreach ($name in 'PresentationCore', 'PresentationFramework', 'WindowsBase', 'System.Xaml') {
  $asm = [AppDomain]::CurrentDomain.GetAssemblies() | Where-Object { $_.GetName().Name -eq $name } | Select-Object -First 1
  if ($asm) { $refs += $asm.Location }
}
$refs = $refs | Select-Object -Unique
$csPath = Join-Path $PSScriptRoot 'orb\XarmanAlarmOverlay.cs'
Add-Type -Path $csPath -ReferencedAssemblies $refs

if ($RenderTest) {
  if ([string]::IsNullOrWhiteSpace($Out)) { throw 'Falta -Out' }
  $canvas = New-Object XarmanAlarmUI.AlarmCanvas
  $canvas.Measure((New-Object System.Windows.Size -ArgumentList 1280, 720))
  $canvas.Arrange((New-Object System.Windows.Rect -ArgumentList 0, 0, 1280, 720))
  $canvas.UpdateLayout()
  $bmp = New-Object System.Windows.Media.Imaging.RenderTargetBitmap -ArgumentList 1280, 720, 96, 96, ([System.Windows.Media.PixelFormats]::Pbgra32)
  $bmp.Render($canvas)
  $enc = New-Object System.Windows.Media.Imaging.PngBitmapEncoder
  $enc.Frames.Add([System.Windows.Media.Imaging.BitmapFrame]::Create($bmp))
  $fs = [System.IO.File]::Create($Out)
  try { $enc.Save($fs) } finally { $fs.Close() }
  exit 0
}

$app = New-Object System.Windows.Application
$app.ShutdownMode = [System.Windows.ShutdownMode]::OnMainWindowClose
$win = New-Object XarmanAlarmUI.GuardianAlarmWindow
[void]$app.Run($win)
