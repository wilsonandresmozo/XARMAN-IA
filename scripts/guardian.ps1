# XARMAN - Guardian anti-tamper: detecta raton/teclado fisico (ignora entradas inyectadas por XARMAN).
# Salida JSON-lines por stdout con prefijo @@XARMAN@@.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8

$csharp = @"
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;

public class XarmanGuardian {
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  [StructLayout(LayoutKind.Sequential)] public struct MSLLHOOKSTRUCT {
    public POINT pt; public uint mouseData; public uint flags; public uint time; public IntPtr dwExtraInfo;
  }
  [StructLayout(LayoutKind.Sequential)] public struct KBDLLHOOKSTRUCT {
    public uint vkCode; public uint scanCode; public uint flags; public uint time; public IntPtr dwExtraInfo;
  }
  [StructLayout(LayoutKind.Sequential)] public struct MSG {
    public IntPtr hwnd; public uint message; public UIntPtr wParam; public IntPtr lParam; public uint time; public POINT pt;
  }
  delegate IntPtr LowLevelProc(int nCode, IntPtr wParam, IntPtr lParam);

  [DllImport("user32.dll", SetLastError = true)]
  static extern IntPtr SetWindowsHookEx(int idHook, LowLevelProc lpfn, IntPtr hMod, uint dwThreadId);
  [DllImport("user32.dll")] static extern bool UnhookWindowsHookEx(IntPtr hhk);
  [DllImport("user32.dll")] static extern IntPtr CallNextHookEx(IntPtr hhk, int nCode, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll")] static extern int GetMessage(out MSG lpMsg, IntPtr hWnd, uint wMsgFilterMin, uint wMsgFilterMax);
  [DllImport("user32.dll")] static extern bool TranslateMessage(ref MSG lpMsg);
  [DllImport("user32.dll")] static extern IntPtr DispatchMessage(ref MSG lpMsg);
  [DllImport("kernel32.dll", CharSet = CharSet.Auto)] static extern IntPtr GetModuleHandle(string lpModuleName);

  const int WH_MOUSE_LL = 14;
  const int WH_KEYBOARD_LL = 13;
  const int WM_MOUSEMOVE = 0x0200;
  const int WM_LBUTTONDOWN = 0x0201;
  const int WM_RBUTTONDOWN = 0x0204;
  const int WM_MBUTTONDOWN = 0x0207;
  const int WM_MOUSEWHEEL = 0x020A;
  const int WM_KEYDOWN = 0x0100;
  const int WM_SYSKEYDOWN = 0x0104;

  static LowLevelProc mouseProc;
  static LowLevelProc keyProc;
  static IntPtr mouseHook = IntPtr.Zero;
  static IntPtr keyHook = IntPtr.Zero;
  static int lastX = -99999;
  static int lastY = -99999;
  static long lastEmitTicks = 0;
  static readonly object writeLock = new object();

  static void Emit(string kind, string detail) {
    long now = DateTime.UtcNow.Ticks;
    if (now - lastEmitTicks < 3000000L) return; // ~300 ms
    lastEmitTicks = now;
    lock (writeLock) {
      Console.WriteLine("@@XARMAN@@{\"event\":\"tamper\",\"kind\":\"" + kind + "\",\"detail\":\"" + detail + "\"}");
      Console.Out.Flush();
    }
  }

  static IntPtr MouseHook(int nCode, IntPtr wParam, IntPtr lParam) {
    try {
      if (nCode >= 0) {
        MSLLHOOKSTRUCT info = (MSLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(MSLLHOOKSTRUCT));
        bool injected = (info.flags & 0x01) != 0 || (info.flags & 0x02) != 0;
        if (!injected) {
          int msg = wParam.ToInt32();
          if (msg == WM_MOUSEMOVE) {
            if (lastX < -9000) {
              lastX = info.pt.X;
              lastY = info.pt.Y;
            } else {
              int dx = Math.Abs(info.pt.X - lastX);
              int dy = Math.Abs(info.pt.Y - lastY);
              if (dx + dy >= 12) {
                lastX = info.pt.X;
                lastY = info.pt.Y;
                Emit("mouse", "move");
              }
            }
          } else if (msg == WM_LBUTTONDOWN || msg == WM_RBUTTONDOWN || msg == WM_MBUTTONDOWN) {
            Emit("mouse", "click");
          } else if (msg == WM_MOUSEWHEEL) {
            Emit("mouse", "wheel");
          }
        }
      }
    } catch { }
    return CallNextHookEx(mouseHook, nCode, wParam, lParam);
  }

  static IntPtr KeyboardHook(int nCode, IntPtr wParam, IntPtr lParam) {
    try {
      if (nCode >= 0) {
        KBDLLHOOKSTRUCT info = (KBDLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(KBDLLHOOKSTRUCT));
        bool injected = (info.flags & 0x10) != 0 || (info.flags & 0x02) != 0;
        int msg = wParam.ToInt32();
        if (!injected && (msg == WM_KEYDOWN || msg == WM_SYSKEYDOWN)) {
          Emit("keyboard", "key");
        }
      }
    } catch { }
    return CallNextHookEx(keyHook, nCode, wParam, lParam);
  }

  public static void Run() {
    IntPtr hMod = GetModuleHandle(Process.GetCurrentProcess().MainModule.ModuleName);
    mouseProc = MouseHook;
    keyProc = KeyboardHook;
    mouseHook = SetWindowsHookEx(WH_MOUSE_LL, mouseProc, hMod, 0);
    keyHook = SetWindowsHookEx(WH_KEYBOARD_LL, keyProc, hMod, 0);
    if (mouseHook == IntPtr.Zero || keyHook == IntPtr.Zero) {
      Console.Error.WriteLine("No se pudieron instalar los hooks de entrada.");
      Environment.Exit(1);
      return;
    }
    Console.WriteLine("@@XARMAN@@{\"event\":\"ready\"}");
    Console.Out.Flush();
    MSG msg;
    while (GetMessage(out msg, IntPtr.Zero, 0, 0) > 0) {
      TranslateMessage(ref msg);
      DispatchMessage(ref msg);
    }
    if (mouseHook != IntPtr.Zero) UnhookWindowsHookEx(mouseHook);
    if (keyHook != IntPtr.Zero) UnhookWindowsHookEx(keyHook);
  }
}
"@

Add-Type -TypeDefinition $csharp -Language CSharp
[XarmanGuardian]::Run()
