param(
  [switch]$RenderTest,
  [string]$Out = '',
  [string]$TestState = 'idle',
  [double]$TestTime = 2.4
)

# XARMAN - Orbe flotante 3D (ventana WPF transparente, sin bordes ni barra de titulo).
# Muestra solo la esfera animada de la IA sobre cualquier ventana; clic = abrir XARMAN,
# clic derecho = menu (Abrir XARMAN / Cerrar orbe). Se cierra solo si el servidor desaparece.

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
$csPath = Join-Path $PSScriptRoot 'orb\XarmanOrb.cs'
Add-Type -Path $csPath -ReferencedAssemblies $refs

if ($RenderTest) {
  if ([string]::IsNullOrWhiteSpace($Out)) { throw 'Falta -Out' }
  $orb = New-Object XarmanOrbUI.XarmanOrb
  $orb.SetTestFrame($TestState, $TestTime)
  $orb.Measure((New-Object System.Windows.Size -ArgumentList 220, 220))
  $orb.Arrange((New-Object System.Windows.Rect -ArgumentList 0, 0, 220, 220))
  $orb.UpdateLayout()
  $bmp = New-Object System.Windows.Media.Imaging.RenderTargetBitmap -ArgumentList 440, 440, 192, 192, ([System.Windows.Media.PixelFormats]::Pbgra32)
  $bmp.Render($orb)
  $enc = New-Object System.Windows.Media.Imaging.PngBitmapEncoder
  $enc.Frames.Add([System.Windows.Media.Imaging.BitmapFrame]::Create($bmp))
  $fs = [System.IO.File]::Create($Out)
  try { $enc.Save($fs) } finally { $fs.Close() }
  exit 0
}

$url = $env:XARMAN_ORB_URL
if ([string]::IsNullOrWhiteSpace($url)) { $url = 'http://127.0.0.1:4765' }
$token = [string]$env:XARMAN_ORB_TOKEN

$script:app = New-Object System.Windows.Application
$script:app.ShutdownMode = [System.Windows.ShutdownMode]::OnExplicitShutdown

$script:win = New-Object System.Windows.Window
$script:win.Title = 'XARMAN ORB'
$script:win.WindowStyle = [System.Windows.WindowStyle]::None
$script:win.AllowsTransparency = $true
$script:win.Background = [System.Windows.Media.Brushes]::Transparent
$script:win.Topmost = $true
$script:win.ShowInTaskbar = $false
$script:win.ShowActivated = $false
$script:win.ResizeMode = [System.Windows.ResizeMode]::NoResize
$script:win.SizeToContent = [System.Windows.SizeToContent]::Manual
$script:win.Width = 220
$script:win.Height = 220
$script:win.WindowStartupLocation = [System.Windows.WindowStartupLocation]::Manual

$wa = [System.Windows.SystemParameters]::WorkArea
$script:win.Left = $wa.Right - $script:win.Width - 6
$script:win.Top = $wa.Bottom - $script:win.Height - 6

$script:orb = New-Object XarmanOrbUI.XarmanOrb
$script:orb.SetServer($url, $token)

$menu = New-Object System.Windows.Controls.ContextMenu
$miOpen = New-Object System.Windows.Controls.MenuItem
$miOpen.Header = 'Abrir XARMAN'
$miOpen.Add_Click({ $script:orb.OpenMain() })
$miHide = New-Object System.Windows.Controls.MenuItem
$miHide.Header = 'Ocultar orbe'
$miHide.Add_Click({ $script:orb.Dismiss() })
[void]$menu.Items.Add($miOpen)
[void]$menu.Items.Add($miHide)
$script:orb.ContextMenu = $menu

$script:win.Content = $script:orb

$script:win.Add_SourceInitialized({
  try {
    $helper = New-Object System.Windows.Interop.WindowInteropHelper -ArgumentList $script:win
    [XarmanOrbUI.OrbWindowSetup]::Apply($helper.Handle, 110.0, 108.0)
  } catch { }
})

# El orbe permanece oculto mientras XARMAN IA este en primer plano; sale al usar otra app.
$script:visTimer = New-Object System.Windows.Threading.DispatcherTimer
$script:visTimer.Interval = [TimeSpan]::FromMilliseconds(150)
$script:visTimer.Add_Tick({
  try {
    $want = $script:orb.ShouldShow
    if ($want -and -not $script:win.IsVisible) {
      $script:win.Show()
      $script:win.Topmost = $true
    } elseif (-not $want -and $script:win.IsVisible) {
      $script:win.Hide()
    }
  } catch { }
})

$script:watch = New-Object System.Windows.Threading.DispatcherTimer
$script:watch.Interval = [TimeSpan]::FromSeconds(4)
$script:watch.Add_Tick({
  if ($script:orb.ServerLost) {
    try {
      if ($script:win.IsVisible) { $script:win.Close() } else { $script:app.Shutdown() }
    } catch {
      $script:app.Shutdown()
    }
  }
})

$script:win.Add_Loaded({
  try { $script:win.Topmost = $true } catch { }
})
$script:win.Add_Closed({
  $script:watch.Stop()
  $script:visTimer.Stop()
  $script:app.Shutdown()
})

$script:orb.StartPolling()
$script:watch.Start()
$script:visTimer.Start()

[void]$script:app.Run()
