param(
  [Parameter(Mandatory = $true)][string]$NodePath,
  [Parameter(Mandatory = $true)][string]$Entry,
  [Parameter(Mandatory = $true)][string]$Root,
  [int]$WaitMs = 800,
  [switch]$NoWindowClose
)

# XARMAN - Reinicio ordenado: cierra la ventana anterior y lanza el nucleo nuevo.
$ErrorActionPreference = 'SilentlyContinue'
if ($WaitMs -gt 0) { Start-Sleep -Milliseconds $WaitMs }

if (-not $NoWindowClose) {
  Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public class XarmanRestartWin {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  public static void CloseByTitle(string title) {
    EnumWindows(delegate(IntPtr h, IntPtr l) {
      if (IsWindowVisible(h)) {
        var sb = new StringBuilder(256);
        GetWindowText(h, sb, 256);
        if (sb.ToString() == title) PostMessage(h, 0x0010, IntPtr.Zero, IntPtr.Zero);
      }
      return true;
    }, IntPtr.Zero);
  }
}
"@
  [XarmanRestartWin]::CloseByTitle('XARMAN - Asistente Personal')
  Start-Sleep -Milliseconds 900
}

Start-Process -FilePath $NodePath -ArgumentList @("`"$Entry`"") -WorkingDirectory $Root -WindowStyle Hidden
