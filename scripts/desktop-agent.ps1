param(
  [string]$Action = '',
  [switch]$Server
)

# XARMAN - Agente de escritorio: ventanas, UI Automation, OCR de pantalla, raton y teclado.
# Modo -Server: proceso persistente que lee peticiones JSON por stdin y responde por stdout
# con el prefijo @@XARMAN@@ (compila C# y carga ensamblados una sola vez -> mucho mas rapido).
# Modo -Action (un solo uso): lee argumentos de XARMAN_DESKTOP_ARGS y escribe un JSON.

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8

$script:A = @{}
function Arg-Str([string]$name, [string]$default = '') {
  if ($script:A.ContainsKey($name) -and $null -ne $script:A[$name]) { return [string]$script:A[$name] }
  return $default
}
function Arg-Int([string]$name, [int]$default = 0) {
  if ($script:A.ContainsKey($name) -and $null -ne $script:A[$name]) {
    $v = 0
    if ([int]::TryParse([string]$script:A[$name], [ref]$v)) { return $v }
  }
  return $default
}

$csharp = @"
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public class WinInfo {
  public long Id;
  public int Pid;
  public string Process;
  public string Title;
  public int X, Y, W, H;
  public bool Minimized;
  public bool Maximized;
  public bool Focused;
}

public class XD {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct WINDOWPLACEMENT {
    public int length; public int flags; public int showCmd;
    public POINT ptMinPosition; public POINT ptMaxPosition; public RECT rcNormalPosition;
  }
  [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT {
    public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo;
  }
  [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT {
    public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo;
  }
  [StructLayout(LayoutKind.Explicit)] public struct INPUTUNION {
    [FieldOffset(0)] public MOUSEINPUT mi;
    [FieldOffset(0)] public KEYBDINPUT ki;
  }
  [StructLayout(LayoutKind.Sequential)] public struct INPUT {
    public uint type; public INPUTUNION u;
  }

  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hWnd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder sb, int max);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr hWnd, StringBuilder sb, int max);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT r);
  [DllImport("user32.dll")] public static extern bool GetWindowPlacement(IntPtr hWnd, ref WINDOWPLACEMENT wp);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern void SwitchToThisWindow(IntPtr hWnd, bool fAltTab);
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr hWnd, int X, int Y, int nWidth, int nHeight, bool bRepaint);
  [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr hWnd, uint uCmd);
  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr hWnd, int nIndex);
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT p);
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr hWnd, uint gaFlags);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, int dwData, UIntPtr dwExtraInfo);
  [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
  [DllImport("user32.dll")] public static extern short VkKeyScan(char ch);
  [DllImport("user32.dll")] public static extern int GetSystemMetrics(int nIndex);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);
  [DllImport("user32.dll", SetLastError = true)] public static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

  public static string ProcName(uint pid) {
    try { return Process.GetProcessById((int)pid).ProcessName; } catch { return "?"; }
  }

  public static string TitleOf(IntPtr h) {
    try {
      StringBuilder sb = new StringBuilder(512);
      GetWindowText(h, sb, 512);
      return sb.ToString().Trim();
    } catch { return ""; }
  }

  public static string ClassOf(IntPtr h) {
    try {
      StringBuilder sb = new StringBuilder(256);
      GetClassName(h, sb, 256);
      return sb.ToString();
    } catch { return ""; }
  }

  public static List<WinInfo> ListWindows() {
    List<WinInfo> res = new List<WinInfo>();
    IntPtr fg = GetForegroundWindow();
    EnumWindows(delegate(IntPtr h, IntPtr l) {
      try {
        if (!IsWindowVisible(h)) return true;
        string title = TitleOf(h);
        if (title.Length == 0) return true;
        if (GetWindow(h, 4) != IntPtr.Zero) return true;
        int ex = GetWindowLong(h, -20);
        if ((ex & 0x80) != 0) return true;
        string cls = ClassOf(h);
        if (cls == "Progman" || cls == "WorkerW" || cls == "Shell_TrayWnd" || cls == "Shell_SecondaryTrayWnd" || cls == "Windows.UI.Core.CoreWindow") return true;
        if (title == "XARMAN ORB" || title == "Program Manager") return true;
        uint pid;
        GetWindowThreadProcessId(h, out pid);
        WinInfo wi = new WinInfo();
        wi.Id = h.ToInt64();
        wi.Pid = (int)pid;
        wi.Process = ProcName(pid);
        wi.Title = title;
        bool mini = IsIconic(h);
        wi.Minimized = mini;
        wi.Maximized = IsZoomed(h);
        wi.Focused = (h == fg);
        if (mini) {
          WINDOWPLACEMENT wp = new WINDOWPLACEMENT();
          wp.length = Marshal.SizeOf(typeof(WINDOWPLACEMENT));
          if (GetWindowPlacement(h, ref wp)) {
            wi.X = wp.rcNormalPosition.Left; wi.Y = wp.rcNormalPosition.Top;
            wi.W = wp.rcNormalPosition.Right - wp.rcNormalPosition.Left;
            wi.H = wp.rcNormalPosition.Bottom - wp.rcNormalPosition.Top;
          }
        } else {
          RECT r;
          if (GetWindowRect(h, out r)) {
            wi.X = r.Left; wi.Y = r.Top; wi.W = r.Right - r.Left; wi.H = r.Bottom - r.Top;
          }
        }
        res.Add(wi);
      } catch { }
      return true;
    }, IntPtr.Zero);
    return res;
  }

  public static WinInfo InfoOf(IntPtr h) {
    WinInfo wi = new WinInfo();
    wi.Id = h.ToInt64();
    uint pid;
    GetWindowThreadProcessId(h, out pid);
    wi.Pid = (int)pid;
    wi.Process = ProcName(pid);
    wi.Title = TitleOf(h);
    bool mini = IsIconic(h);
    wi.Minimized = mini;
    wi.Maximized = IsZoomed(h);
    wi.Focused = (h == GetForegroundWindow());
    if (mini) {
      WINDOWPLACEMENT wp = new WINDOWPLACEMENT();
      wp.length = Marshal.SizeOf(typeof(WINDOWPLACEMENT));
      if (GetWindowPlacement(h, ref wp)) {
        wi.X = wp.rcNormalPosition.Left; wi.Y = wp.rcNormalPosition.Top;
        wi.W = wp.rcNormalPosition.Right - wp.rcNormalPosition.Left;
        wi.H = wp.rcNormalPosition.Bottom - wp.rcNormalPosition.Top;
      }
    } else {
      RECT r;
      if (GetWindowRect(h, out r)) {
        wi.X = r.Left; wi.Y = r.Top; wi.W = r.Right - r.Left; wi.H = r.Bottom - r.Top;
      }
    }
    return wi;
  }

  public static bool Activate(IntPtr h) {
    if (!IsWindow(h)) return false;
    if ((GetWindowLong(h, -20) & 0x08000000) != 0) {
      // ventana no activable: no se puede enfocar
    }
    if (IsIconic(h)) { ShowWindow(h, 9); Thread.Sleep(120); }
    if (GetForegroundWindow() == h) return true;
    uint pid;
    uint fgThread = GetWindowThreadProcessId(GetForegroundWindow(), out pid);
    uint thisThread = GetCurrentThreadId();
    bool att = (fgThread != 0 && fgThread != thisThread) && AttachThreadInput(thisThread, fgThread, true);
    keybd_event(0x12, 0, 0, UIntPtr.Zero);
    keybd_event(0x12, 0, 2, UIntPtr.Zero);
    SetForegroundWindow(h);
    BringWindowToTop(h);
    SetWindowPos(h, new IntPtr(0), 0, 0, 0, 0, 0x0043);
    if (att) AttachThreadInput(thisThread, fgThread, false);
    if (GetForegroundWindow() != h) { SwitchToThisWindow(h, true); }
    Thread.Sleep(180);
    return GetForegroundWindow() == h;
  }

  public static bool Click(int x, int y, string button, int count) {
    if (!SetCursorPos(x, y)) return false;
    Thread.Sleep(60);
    uint down = 0x0002, up = 0x0004;
    if (button == "right") { down = 0x0008; up = 0x0010; }
    else if (button == "middle") { down = 0x0020; up = 0x0040; }
    for (int i = 0; i < count; i++) {
      mouse_event(down, 0, 0, 0, UIntPtr.Zero);
      Thread.Sleep(55);
      mouse_event(up, 0, 0, 0, UIntPtr.Zero);
      if (i < count - 1) Thread.Sleep(90);
    }
    return true;
  }

  public static void Wheel(int notches) {
    mouse_event(0x0800, 0, 0, notches * 120, UIntPtr.Zero);
  }

  public static void Drag(int x1, int y1, int x2, int y2, int durationMs) {
    SetCursorPos(x1, y1);
    Thread.Sleep(70);
    mouse_event(0x0002, 0, 0, 0, UIntPtr.Zero);
    Thread.Sleep(100);
    int steps = Math.Max(8, durationMs / 20);
    for (int i = 1; i <= steps; i++) {
      int cx = x1 + (x2 - x1) * i / steps;
      int cy = y1 + (y2 - y1) * i / steps;
      SetCursorPos(cx, cy);
      Thread.Sleep(Math.Max(5, durationMs / steps));
    }
    Thread.Sleep(80);
    mouse_event(0x0004, 0, 0, 0, UIntPtr.Zero);
  }

  public static int[] CursorPos() {
    POINT p;
    GetCursorPos(out p);
    int[] res = new int[2];
    res[0] = p.X; res[1] = p.Y;
    return res;
  }

  public static WinInfo WindowAt(int x, int y) {
    POINT p; p.X = x; p.Y = y;
    IntPtr h = WindowFromPoint(p);
    if (h == IntPtr.Zero) return null;
    IntPtr root = GetAncestor(h, 2);
    if (root != IntPtr.Zero) h = root;
    return InfoOf(h);
  }

  public static void TapVk(byte vk) {
    keybd_event(vk, 0, 0, UIntPtr.Zero);
    Thread.Sleep(35);
    keybd_event(vk, 0, 2, UIntPtr.Zero);
    Thread.Sleep(25);
  }

  public static int TokenVk(string tok, out bool shift) {
    shift = false;
    switch (tok) {
      case "ctrl": case "control": return 0x11;
      case "alt": return 0x12;
      case "shift": return 0x10;
      case "win": case "windows": case "meta": return 0x5B;
      case "enter": case "return": return 0x0D;
      case "tab": return 0x09;
      case "esc": case "escape": return 0x1B;
      case "space": case "espacio": return 0x20;
      case "backspace": case "back": return 0x08;
      case "delete": case "del": case "supr": return 0x2E;
      case "insert": case "ins": return 0x2D;
      case "up": case "arriba": return 0x26;
      case "down": case "abajo": return 0x28;
      case "left": case "izquierda": return 0x25;
      case "right": case "derecha": return 0x27;
      case "home": case "inicio": return 0x24;
      case "end": case "fin": return 0x23;
      case "pageup": case "pgup": return 0x21;
      case "pagedown": case "pgdn": return 0x22;
      case "capslock": return 0x14;
      case "printscreen": case "prtsc": return 0x2C;
      case "playpause": case "play": return 0xB3;
      case "prevtrack": return 0xB1;
      case "nexttrack": return 0xB0;
      case "stop": return 0xB2;
      case "volumeup": return 0xAF;
      case "volumedown": return 0xAE;
      case "mute": return 0xAD;
    }
    if (tok.Length >= 2 && tok[0] == 'f') {
      int n;
      if (int.TryParse(tok.Substring(1), out n) && n >= 1 && n <= 12) return 0x70 + (n - 1);
    }
    if (tok.Length == 1) {
      char c0 = tok[0];
      if (c0 >= 'a' && c0 <= 'z') return 0x41 + (c0 - 'a');
      if (c0 >= '0' && c0 <= '9') return 0x30 + (c0 - '0');
      short v = VkKeyScan(c0);
      if (v != -1) { shift = ((v >> 8) & 1) == 1; return v & 0xFF; }
    }
    return -1;
  }

  public static bool PressCombo(string spec) {
    string[] raw = spec.Split('+');
    List<int> vks = new List<int>();
    List<bool> shifts = new List<bool>();
    foreach (string r in raw) {
      string tok = r.Trim().ToLowerInvariant();
      if (tok.Length == 0) continue;
      bool sh;
      int vk = TokenVk(tok, out sh);
      if (vk < 0) return false;
      vks.Add(vk);
      shifts.Add(sh);
    }
    if (vks.Count == 0) return false;
    for (int i = 0; i < vks.Count; i++) {
      if (shifts[i]) keybd_event(0x10, 0, 0, UIntPtr.Zero);
      keybd_event((byte)vks[i], 0, 0, UIntPtr.Zero);
      Thread.Sleep(28);
    }
    for (int i = vks.Count - 1; i >= 0; i--) {
      keybd_event((byte)vks[i], 0, 2, UIntPtr.Zero);
      if (shifts[i]) keybd_event(0x10, 0, 2, UIntPtr.Zero);
      Thread.Sleep(22);
    }
    return true;
  }

  public static bool TypeText(string text) {
    if (text == null) return false;
    foreach (char ch in text) {
      if (ch == '\r') continue;
      if (ch == '\n') { TapVk(0x0D); continue; }
      if (ch == '\t') { TapVk(0x09); continue; }
      INPUT[] a = new INPUT[2];
      a[0].type = 1;
      a[0].u.ki.wScan = ch;
      a[0].u.ki.dwFlags = 0x0004;
      a[1].type = 1;
      a[1].u.ki.wScan = ch;
      a[1].u.ki.dwFlags = 0x0004 | 0x0002;
      SendInput(2, a, Marshal.SizeOf(typeof(INPUT)));
      Thread.Sleep(4);
    }
    return true;
  }

  public static int ScreenWidth() { return GetSystemMetrics(0); }
  public static int ScreenHeight() { return GetSystemMetrics(1); }
  public static int VirtX() { return GetSystemMetrics(76); }
  public static int VirtY() { return GetSystemMetrics(77); }
  public static int VirtW() { return GetSystemMetrics(78); }
  public static int VirtH() { return GetSystemMetrics(79); }
}
"@

Add-Type -TypeDefinition $csharp
[void][XD]::SetProcessDPIAware()

function Convert-Win($w) {
  if ($null -eq $w) { return $null }
  return @{
    id = [int64]$w.Id; process = $w.Process; title = $w.Title
    x = $w.X; y = $w.Y; w = $w.W; h = $w.H
    minimized = [bool]$w.Minimized; maximized = [bool]$w.Maximized; focused = [bool]$w.Focused
  }
}

function Get-Windows {
  $list = [XD]::ListWindows()
  $out = @()
  foreach ($w in $list) { $out += (Convert-Win $w) }
  return , $out
}

function Select-Window([string]$selector, [int]$index) {
  $wins = Get-Windows
  if ($wins.Count -eq 0) { throw 'No hay ventanas visibles.' }
  $sel = $selector.Trim()
  if ($sel.Length -eq 0) {
    $fg = $wins | Where-Object { $_.focused } | Select-Object -First 1
    if ($fg) { return $fg }
    return $wins[0]
  }
  # por ID numerico (decimal o 0x...)
  $idVal = [int64]0
  $isId = $false
  if ($sel -match '^0x[0-9a-fA-F]+$') {
    try { $idVal = [Convert]::ToInt64($sel.Substring(2), 16); $isId = $true } catch { }
  } elseif ($sel -match '^\d+$') {
    try { $idVal = [int64]::Parse($sel); $isId = $true } catch { }
  }
  $matches = @()
  if ($isId) {
    $matches = @($wins | Where-Object { $_.id -eq $idVal })
  } else {
    $low = $sel.ToLowerInvariant()
    $exact = @($wins | Where-Object { $_.process.ToLowerInvariant() -eq $low })
    if ($exact.Count -gt 0) {
      $matches = $exact
    } else {
      $matches = @($wins | Where-Object {
        $_.process.ToLowerInvariant().Contains($low) -or $_.title.ToLowerInvariant().Contains($low)
      })
    }
  }
  if ($matches.Count -eq 0) {
    $names = ($wins | Select-Object -First 12 | ForEach-Object { $_.process } | Select-Object -Unique) -join ', '
    throw "No encontre ninguna ventana que coincida con '$sel'. Ventanas disponibles (procesos): $names"
  }
  if ($index -lt 1) { $index = 1 }
  if ($index -gt $matches.Count) { $index = $matches.Count }
  return $matches[$index - 1]
}

# Precarga de ensamblados para que la primera accion sea rapida.
try { Add-Type -AssemblyName UIAutomationClient; Add-Type -AssemblyName UIAutomationTypes } catch { }
try { Add-Type -AssemblyName System.Drawing; Add-Type -AssemblyName System.Runtime.WindowsRuntime } catch { }
try {
  $null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
  $null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Foundation, ContentType = WindowsRuntime]
  $null = [Windows.Storage.StorageFile, Windows.Foundation, ContentType = WindowsRuntime]
} catch { }


function Invoke-DesktopAction([string]$ActionName, [hashtable]$ArgsMap) {
  $script:A = $ArgsMap
  try {
    switch ($ActionName) {
    'list_windows' {
      $wins = Get-Windows
      return @{
        ok = $true
        screen = @{ w = [XD]::ScreenWidth(); h = [XD]::ScreenHeight() }
        windows = $wins
      }
    }

    'manage_window' {
      $act = (Arg-Str 'action' 'focus').ToLowerInvariant()
      $selector = Arg-Str 'window' (Arg-Str 'target' '')
      $index = Arg-Int 'index' 1
      $target = Select-Window $selector $index
      $h = [IntPtr][int64]$target.id
      $focused = $null
      switch ($act) {
        'focus' {
          $focused = [XD]::Activate($h)
        }
        'minimize' {
          [void][XD]::ShowWindow($h, 6)
        }
        'maximize' {
          [void][XD]::ShowWindow($h, 3)
          $focused = [XD]::Activate($h)
        }
        'restore' {
          [void][XD]::ShowWindow($h, 9)
          $focused = [XD]::Activate($h)
        }
        'close' {
          [void][XD]::PostMessage($h, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero)
        }
        'move' {
          $x = Arg-Int 'x' -99999
          $y = Arg-Int 'y' -99999
          $w = Arg-Int 'width' 0
          $hh = Arg-Int 'height' 0
          if ($x -eq -99999 -or $y -eq -99999 -or $w -lt 50 -or $hh -lt 50) { throw 'Para mover usa x, y, width y height validos.' }
          [void][XD]::MoveWindow($h, $x, $y, $w, $hh, $true)
        }
        default { throw "Accion de ventana no valida: $act" }
      }
      Start-Sleep -Milliseconds 220
      $after = $target
      if ($act -ne 'close') {
        try { $after = Convert-Win ([XD]::InfoOf($h)) } catch { }
      }
      return @{ ok = $true; action = $act; focused = $focused; window = $after }
    }

    'inspect_window' {
      Add-Type -AssemblyName UIAutomationClient
      Add-Type -AssemblyName UIAutomationTypes
      $selector = Arg-Str 'window' (Arg-Str 'target' '')
      $index = Arg-Int 'index' 1
      if ($selector.Trim().Length -eq 0) {
        $fg = [XD]::GetForegroundWindow()
        if ($fg -eq [IntPtr]::Zero) { throw 'No hay ventana en primer plano.' }
        $target = Convert-Win ([XD]::InfoOf($fg))
      } else {
        $target = Select-Window $selector $index
      }
      $h = [IntPtr][int64]$target.id
      if ($target.minimized) { throw "La ventana '$($target.title)' esta minimizada; usa manage_window con action='focus' primero." }
      $query = (Arg-Str 'query' '').Trim().ToLowerInvariant()
      $max = Arg-Int 'max' 80
      if ($max -lt 5) { $max = 5 }
      if ($max -gt 200) { $max = 200 }
      $root = [System.Windows.Automation.AutomationElement]::FromHandle($h)
      if (-not $root) { throw 'UI Automation no pudo acceder a la ventana.' }
      $all = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
      if ($all.Count -lt 40) {
        # Chromium/Electron activa su arbol de accesibilidad de forma perezosa: reintentamos.
        Start-Sleep -Milliseconds 350
        $again = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
        if ($again.Count -gt $all.Count) { $all = $again }
      }
      $want = @('Button', 'Hyperlink', 'CheckBox', 'RadioButton', 'ComboBox', 'Edit', 'ListItem', 'TabItem', 'MenuItem', 'TreeItem', 'DataItem', 'Slider', 'Spinner', 'Text', 'Image', 'Header', 'HeaderItem', 'Pane', 'Custom', 'List', 'Document')
      $items = New-Object System.Collections.ArrayList
      $seen = @{}
      foreach ($el in $all) {
        try {
          $r = $el.Current.BoundingRectangle
          if ($r.IsEmpty) { continue }
          $rx = [double]$r.X; $ry = [double]$r.Y; $rw = [double]$r.Width; $rh = [double]$r.Height
          if ([double]::IsNaN($rx) -or [double]::IsNaN($ry) -or [double]::IsInfinity($rx) -or [double]::IsInfinity($ry)) { continue }
          if ([double]::IsNaN($rw) -or [double]::IsNaN($rh) -or [double]::IsInfinity($rw) -or [double]::IsInfinity($rh)) { continue }
          if ($rw -le 0 -or $rh -le 0 -or $rw -gt 6000 -or $rh -gt 6000) { continue }
          if ($el.Current.IsOffscreen) { continue }
          $type = ($el.Current.ControlType.ProgrammaticName -replace 'ControlType\.', '')
          if ($want -notcontains $type) { continue }
          $name = [string]$el.Current.Name
          if ($null -eq $name) { $name = '' }
          $name = ($name -replace '\s+', ' ').Trim()
          if ($name.Length -eq 0) {
            $focusable = $false
            try { $focusable = [bool]$el.Current.IsKeyboardFocusable } catch { }
            if ($focusable -and ($type -eq 'Edit' -or $type -eq 'Pane' -or $type -eq 'Custom' -or $type -eq 'ComboBox' -or $type -eq 'Document')) {
              $name = '(campo interactivo sin nombre)'
            } else {
              continue
            }
          }
          if ($query.Length -gt 0 -and -not $name.ToLowerInvariant().Contains($query)) { continue }
          $cx = [int]($rx + $rw / 2); $cy = [int]($ry + $rh / 2)
          $key = "$type|$name|$cx|$cy"
          if ($seen.ContainsKey($key)) { continue }
          $seen[$key] = $true
          [void]$items.Add(@{
            type = $type; name = $name; cx = $cx; cy = $cy; x = [int]$rx; y = [int]$ry; w = [int]$rw; h = [int]$rh
          })
        } catch { }
      }
      $sorted = @($items | Sort-Object @{ Expression = { $_.y } }, @{ Expression = { $_.x } })
      $total = $sorted.Count
      $limited = @($sorted | Select-Object -First $max)
      return @{
        ok = $true
        window = $target
        total = $total
        returned = $limited.Count
        elements = $limited
      }
    }

    'read_screen' {
      Add-Type -AssemblyName System.Drawing
      Add-Type -AssemblyName System.Runtime.WindowsRuntime
      $null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
      $null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Foundation, ContentType = WindowsRuntime]
      $null = [Windows.Storage.StorageFile, Windows.Foundation, ContentType = WindowsRuntime]
      $asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]
      function Await-WinRt($WinRtTask, $ResultType) {
        $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
        $netTask = $asTask.Invoke($null, @($WinRtTask))
        $netTask.Wait(-1) | Out-Null
        $netTask.Result
      }
      $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
      if (-not $engine) { throw 'El motor OCR de Windows no esta disponible en este idioma.' }
      $sw = [XD]::ScreenWidth(); $sh = [XD]::ScreenHeight()
      $bmp = New-Object System.Drawing.Bitmap -ArgumentList $sw, $sh
      $g = [System.Drawing.Graphics]::FromImage($bmp)
      $g.CopyFromScreen(0, 0, 0, 0, (New-Object System.Drawing.Size -ArgumentList $sw, $sh))
      $g.Dispose()
      $scale = 1.0
      $maxDim = [Windows.Media.Ocr.OcrEngine]::MaxImageDimension
      $ocrBmp = $bmp
      if ($sw -gt $maxDim -or $sh -gt $maxDim) {
        $scale = [Math]::Min($maxDim / [double]$sw, $maxDim / [double]$sh)
        $nw = [int]($sw * $scale); $nh = [int]($sh * $scale)
        $ocrBmp = New-Object System.Drawing.Bitmap -ArgumentList $nw, $nh
        $g2 = [System.Drawing.Graphics]::FromImage($ocrBmp)
        $g2.DrawImage($bmp, 0, 0, $nw, $nh)
        $g2.Dispose()
      }
      $tmp = Join-Path $env:TEMP ("xarman-ocr-" + [Guid]::NewGuid().ToString('N') + ".png")
      try {
        $ocrBmp.Save($tmp, [System.Drawing.Imaging.ImageFormat]::Png)
        if ($ocrBmp -ne $bmp) { $ocrBmp.Dispose() }
        $bmp.Dispose()
        $file = Await-WinRt ([Windows.Storage.StorageFile]::GetFileFromPathAsync($tmp)) ([Windows.Storage.StorageFile])
        $stream = Await-WinRt ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
        $decoder = Await-WinRt ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
        $sbitmap = Await-WinRt ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
        $res = Await-WinRt ($engine.RecognizeAsync($sbitmap)) ([Windows.Media.Ocr.OcrResult])
        $stream.Dispose()
        $lines = @()
        $inv = 1.0 / $scale
        foreach ($line in $res.Lines) {
          $txt = ([string]$line.Text).Trim()
          if ($txt.Length -eq 0) { continue }
          $minX = [double]::MaxValue; $minY = [double]::MaxValue; $maxX = 0.0; $maxY = 0.0
          foreach ($wd in $line.Words) {
            $wr = $wd.BoundingRect
            if ($wr.X -lt $minX) { $minX = $wr.X }
            if ($wr.Y -lt $minY) { $minY = $wr.Y }
            if (($wr.X + $wr.Width) -gt $maxX) { $maxX = $wr.X + $wr.Width }
            if (($wr.Y + $wr.Height) -gt $maxY) { $maxY = $wr.Y + $wr.Height }
          }
          $x = [int]($minX * $inv); $y = [int]($minY * $inv)
          $w = [int](($maxX - $minX) * $inv); $h = [int](($maxY - $minY) * $inv)
          $lines += @{ text = $txt; x = $x; y = $y; w = $w; h = $h; cx = [int]($x + $w / 2); cy = [int]($y + $h / 2) }
        }
        return @{ ok = $true; screen = @{ w = $sw; h = $sh }; lines = $lines; language = $engine.RecognizerLanguage.LanguageTag }
      } finally {
        Remove-Item -Force $tmp -ErrorAction SilentlyContinue
      }
    }

    'mouse' {
      $act = (Arg-Str 'action' 'click').ToLowerInvariant()
      $vx = [XD]::VirtX(); $vy = [XD]::VirtY(); $vw = [XD]::VirtW(); $vh = [XD]::VirtH()
      $hasXY = $A.ContainsKey('x') -and $A.ContainsKey('y')
      if ($act -eq 'scroll') {
        if ($hasXY) {
          $x = Arg-Int 'x' 0; $y = Arg-Int 'y' 0
          if ($x -lt $vx -or $x -ge ($vx + $vw) -or $y -lt $vy -or $y -ge ($vy + $vh)) { throw "Coordenadas ($x,$y) fuera de la pantalla." }
          [void][XD]::SetCursorPos($x, $y)
          Start-Sleep -Milliseconds 60
        }
        $amount = Arg-Int 'amount' 3
        if ($amount -eq 0) { $amount = 3 }
        [XD]::Wheel($amount)
        Start-Sleep -Milliseconds 120
      } elseif ($act -eq 'move') {
        if (-not $hasXY) { throw 'Falta x, y para mover el raton.' }
        $x = Arg-Int 'x' 0; $y = Arg-Int 'y' 0
        if ($x -lt $vx -or $x -ge ($vx + $vw) -or $y -lt $vy -or $y -ge ($vy + $vh)) { throw "Coordenadas ($x,$y) fuera de la pantalla." }
        [void][XD]::SetCursorPos($x, $y)
      } elseif ($act -eq 'drag') {
        $x = Arg-Int 'x' -99999; $y = Arg-Int 'y' -99999
        $tx = Arg-Int 'to_x' -99999; $ty = Arg-Int 'to_y' -99999
        if ($x -eq -99999 -or $y -eq -99999 -or $tx -eq -99999 -or $ty -eq -99999) { throw 'Para arrastrar usa x, y, to_x y to_y.' }
        if ($x -lt $vx -or $x -ge ($vx + $vw) -or $y -lt $vy -or $y -ge ($vy + $vh) -or $tx -lt $vx -or $tx -ge ($vx + $vw) -or $ty -lt $vy -or $ty -ge ($vy + $vh)) { throw 'Coordenadas de arrastre fuera de la pantalla.' }
        $dur = Arg-Int 'duration_ms' 500
        [XD]::Drag($x, $y, $tx, $ty, $dur)
      } else {
        if (-not $hasXY) { throw 'Falta x, y (pixeles fisicos de pantalla).' }
        $x = Arg-Int 'x' 0; $y = Arg-Int 'y' 0
        if ($x -lt $vx -or $x -ge ($vx + $vw) -or $y -lt $vy -or $y -ge ($vy + $vh)) { throw "Coordenadas ($x,$y) fuera de la pantalla." }
        $button = Arg-Str 'button' 'left'
        if ($act -eq 'right_click') { $button = 'right'; $act = 'click' }
        if ($act -eq 'middle_click') { $button = 'middle'; $act = 'click' }
        if ($act -eq 'double_click') { $count = 2 } else { $count = 1 }
        if ($act -ne 'click') { throw "Accion de raton no valida: $act" }
        if (-not [XD]::Click($x, $y, $button, $count)) { throw 'No se pudo mover el cursor.' }
        Start-Sleep -Milliseconds 140
      }
      $cur = [XD]::CursorPos()
      $at = $null
      try { $at = Convert-Win ([XD]::WindowAt($cur[0], $cur[1])) } catch { }
      return @{ ok = $true; action = $act; cursor = @{ x = $cur[0]; y = $cur[1] }; at = $at }
    }

    'keyboard' {
      $act = (Arg-Str 'action' '').ToLowerInvariant()
      $text = Arg-Str 'text' ''
      $keys = Arg-Str 'keys' ''
      if ($act -eq '' ) {
        if ($text.Length -gt 0) { $act = 'type' } elseif ($keys.Length -gt 0) { $act = 'press' } else { throw 'Indica action (type o press), text o keys.' }
      }
      switch ($act) {
        'type' {
          if ($text.Length -eq 0) { throw 'Falta text para escribir.' }
          if ($text.Length -gt 4000) { throw 'Texto demasiado largo (maximo 4000).' }
          [void][XD]::TypeText($text)
          Start-Sleep -Milliseconds 80
          return @{ ok = $true; message = "Texto escrito ($($text.Length) caracteres)." }
        }
        'press' {
          if ($keys.Length -eq 0) { throw 'Falta keys (ej. ctrl+l, enter, alt+tab).' }
          $ok = [XD]::PressCombo($keys)
          if (-not $ok) { throw "Combinacion de teclas no reconocida: $keys" }
          Start-Sleep -Milliseconds 80
          return @{ ok = $true; message = "Teclas pulsadas: $keys" }
        }
        default { throw "Accion de teclado no valida: $act" }
      }
    }

    'media' {
      $act = (Arg-Str 'action' '').ToLowerInvariant()
      $vk = 0
      $label = ''
      switch ($act) {
        'play_pause' { $vk = 0xB3; $label = 'Reproducir/Pausar' }
        'pause' { $vk = 0xB3; $label = 'Pausar' }
        'resume' { $vk = 0xB3; $label = 'Reanudar' }
        'next' { $vk = 0xB0; $label = 'Siguiente cancion' }
        'next_track' { $vk = 0xB0; $label = 'Siguiente cancion' }
        'previous' { $vk = 0xB1; $label = 'Cancion anterior' }
        'prev' { $vk = 0xB1; $label = 'Cancion anterior' }
        'stop' { $vk = 0xB2; $label = 'Detener musica' }
        'mute' { $vk = 0xAD; $label = 'Silenciar' }
        'volume_up' { $vk = 0xAF; $label = 'Subir volumen' }
        'volume_down' { $vk = 0xAE; $label = 'Bajar volumen' }
        default { throw "Accion multimedia no valida: $act" }
      }
      [XD]::TapVk([byte]$vk)
      Start-Sleep -Milliseconds 60
      return @{ ok = $true; media = $act; message = "Tecla multimedia: $label" }
    }

    'navigate_window' {
      $selector = Arg-Str 'window' (Arg-Str 'target' '')
      $index = Arg-Int 'index' 1
      $url = Arg-Str 'url' ''
      if ($url -notmatch '^https?://') { throw 'URL invalida para navegar.' }
      $target = Select-Window $selector $index
      $h = [IntPtr][int64]$target.id
      [void][XD]::Activate($h)
      Start-Sleep -Milliseconds 300
      if ([XD]::GetForegroundWindow() -ne $h) {
        [void][XD]::Activate($h)
        Start-Sleep -Milliseconds 350
      }
      if ([XD]::GetForegroundWindow() -ne $h) {
        throw "No se pudo poner en primer plano la ventana '$($target.title)' para navegar."
      }
      [void][XD]::PressCombo('ctrl+l')
      Start-Sleep -Milliseconds 240
      [void][XD]::TypeText($url)
      Start-Sleep -Milliseconds 200
      [void][XD]::PressCombo('enter')
      Start-Sleep -Milliseconds 550
      $after = $target
      try { $after = Convert-Win ([XD]::InfoOf($h)) } catch { }
      return @{ ok = $true; window = $after; url = $url }
    }

    default { return @{ ok = $false; error = "Accion desconocida: $ActionName" } }
    }
    return @{ ok = $false; error = "Accion desconocida: $ActionName" }
  } catch {
    return @{ ok = $false; error = $_.Exception.Message }
  }
}

function Convert-ArgsFromObject($obj) {
  $map = @{}
  if ($obj) {
    foreach ($p in $obj.PSObject.Properties) { $map[$p.Name] = $p.Value }
  }
  return $map
}

if ($Server) {
  [Console]::InputEncoding = [Text.Encoding]::UTF8
  while ($true) {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line) { break }
    $line = $line.Trim()
    if ($line.Length -eq 0) { continue }
    $reqId = $null
    try {
      $req = $line | ConvertFrom-Json
      $reqId = $req.id
      $result = Invoke-DesktopAction ([string]$req.action) (Convert-ArgsFromObject $req.args)
      if ($null -eq $result) { $result = @{ ok = $false; error = 'Sin resultado.' } }
      if ($result -is [hashtable]) { $result['id'] = $reqId }
      $json = $result | ConvertTo-Json -Depth 7 -Compress
      [Console]::Out.WriteLine('@@XARMAN@@' + $json)
    } catch {
      $errJson = @{ ok = $false; error = $_.Exception.Message; id = $reqId } | ConvertTo-Json -Compress
      [Console]::Out.WriteLine('@@XARMAN@@' + $errJson)
    }
    [Console]::Out.Flush()
  }
  exit 0
}

$map = @{}
if ($env:XARMAN_DESKTOP_ARGS) {
  try { $map = Convert-ArgsFromObject ($env:XARMAN_DESKTOP_ARGS | ConvertFrom-Json) } catch { }
}
$res = Invoke-DesktopAction $Action $map
[Console]::Out.Write(($res | ConvertTo-Json -Depth 7 -Compress))
