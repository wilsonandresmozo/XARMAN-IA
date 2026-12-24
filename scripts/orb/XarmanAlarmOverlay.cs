using System;
using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Threading;

namespace XarmanAlarmUI
{
    /// <summary>
    /// Ventana WPF de pantalla completa para la alarma del modo guardian:
    /// esfera roja gigante, siempre encima, sin cerrar ni minimizar; solo desaparece
    /// cuando el servidor la termina tras la autorizacion desde el celular.
    /// </summary>
    public class GuardianAlarmWindow : Window
    {
        private const int WM_SYSCOMMAND = 0x0112;
        private const int SC_MINIMIZE = 0xF020;
        private const int SC_CLOSE = 0xF060;
        private const int WH_KEYBOARD_LL = 13;
        private const uint LLKHF_ALTDOWN = 0x20;
        private const int VK_TAB = 0x09;
        private const int VK_ESCAPE = 0x1B;
        private const int VK_F4 = 0x73;
        private const int VK_LWIN = 0x5B;
        private const int VK_RWIN = 0x5C;
        private const int VK_CONTROL = 0x11;
        private const int VK_MENU = 0x12;
        private const int SM_CXSCREEN = 0;
        private const int SM_CYSCREEN = 1;
        private const int SM_XVIRTUALSCREEN = 76;
        private const int SM_YVIRTUALSCREEN = 77;
        private const int SM_CXVIRTUALSCREEN = 78;
        private const int SM_CYVIRTUALSCREEN = 79;

        private delegate IntPtr LowLevelKeyboardProc(int nCode, IntPtr wParam, IntPtr lParam);

        [StructLayout(LayoutKind.Sequential)]
        private struct KBDLLHOOKSTRUCT
        {
            public uint vkCode;
            public uint scanCode;
            public uint flags;
            public uint time;
            public IntPtr dwExtraInfo;
        }

        [DllImport("user32.dll", SetLastError = true)]
        private static extern IntPtr SetWindowsHookEx(int idHook, LowLevelKeyboardProc lpfn, IntPtr hMod, uint dwThreadId);
        [DllImport("user32.dll")] private static extern bool UnhookWindowsHookEx(IntPtr hhk);
        [DllImport("user32.dll")] private static extern IntPtr CallNextHookEx(IntPtr hhk, int nCode, IntPtr wParam, IntPtr lParam);
        [DllImport("user32.dll")] private static extern short GetAsyncKeyState(int vKey);
        [DllImport("user32.dll")] private static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);
        [DllImport("user32.dll")] private static extern int GetSystemMetrics(int nIndex);
        [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr hWnd);
        [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
        [DllImport("kernel32.dll", CharSet = CharSet.Auto)] private static extern IntPtr GetModuleHandle(string lpModuleName);

        private readonly AlarmCanvas _canvas;
        private IntPtr _hwnd = IntPtr.Zero;
        private IntPtr _hook = IntPtr.Zero;
        private LowLevelKeyboardProc _hookProc;
        private bool _allowClose = false;
        private int _parentPid = 0;
        private DispatcherTimer _guardTimer;
        private DispatcherTimer _parentTimer;

        public GuardianAlarmWindow()
        {
            Title = "XARMAN GUARDIAN";
            WindowStyle = WindowStyle.None;
            ResizeMode = ResizeMode.NoResize;
            ShowInTaskbar = false;
            Topmost = true;
            WindowStartupLocation = WindowStartupLocation.Manual;
            Background = new SolidColorBrush(Color.FromRgb(10, 0, 4));
            _canvas = new AlarmCanvas();
            Content = _canvas;
            Left = 0;
            Top = 0;
            Width = SystemParameters.PrimaryScreenWidth;
            Height = SystemParameters.PrimaryScreenHeight;
            int.TryParse(Environment.GetEnvironmentVariable("XARMAN_GUARDIAN_PARENT_PID") ?? "", out _parentPid);
            SourceInitialized += OnSourceInitialized;
            Loaded += OnLoaded;
            Closing += OnClosing;
            StateChanged += OnStateChanged;
            Deactivated += OnDeactivated;
        }

        private void OnSourceInitialized(object sender, EventArgs e)
        {
            try
            {
                var helper = new System.Windows.Interop.WindowInteropHelper(this);
                _hwnd = helper.Handle;
                var source = System.Windows.Interop.HwndSource.FromHwnd(_hwnd);
                if (source != null) source.AddHook(WndProc);
            }
            catch { }
        }

        private IntPtr WndProc(IntPtr hwnd, int msg, IntPtr wParam, IntPtr lParam, ref bool handled)
        {
            if (msg == WM_SYSCOMMAND)
            {
                int cmd = (int)(wParam.ToInt64() & 0xFFF0);
                if (cmd == SC_MINIMIZE || cmd == SC_CLOSE)
                {
                    handled = true;
                    return IntPtr.Zero;
                }
            }
            return IntPtr.Zero;
        }

        private void MakeFullscreen()
        {
            try
            {
                int x = GetSystemMetrics(SM_XVIRTUALSCREEN);
                int y = GetSystemMetrics(SM_YVIRTUALSCREEN);
                int w = GetSystemMetrics(SM_CXVIRTUALSCREEN);
                int h = GetSystemMetrics(SM_CYVIRTUALSCREEN);
                if (w <= 0 || h <= 0)
                {
                    x = 0; y = 0;
                    w = GetSystemMetrics(SM_CXSCREEN);
                    h = GetSystemMetrics(SM_CYSCREEN);
                }
                if (_hwnd != IntPtr.Zero)
                {
                    // HWND_TOPMOST (-1), SWP_SHOWWINDOW (0x40)
                    SetWindowPos(_hwnd, new IntPtr(-1), x, y, w, h, 0x0040);
                }
            }
            catch { }
        }

        private void OnLoaded(object sender, RoutedEventArgs e)
        {
            try
            {
                MakeFullscreen();
                Activate();
                Focus();
                Keyboard.Focus(_canvas);
                _hookProc = KeyboardProc;
                IntPtr hMod = GetModuleHandle(Process.GetCurrentProcess().MainModule.ModuleName);
                _hook = SetWindowsHookEx(WH_KEYBOARD_LL, _hookProc, hMod, 0);

                _guardTimer = new DispatcherTimer();
                _guardTimer.Interval = TimeSpan.FromMilliseconds(400);
                _guardTimer.Tick += delegate
                {
                    if (_allowClose) return;
                    if (WindowState == WindowState.Minimized)
                    {
                        WindowState = WindowState.Normal;
                    }
                    MakeFullscreen();
                    if (_hwnd != IntPtr.Zero && GetForegroundWindow() != _hwnd)
                    {
                        try { SetForegroundWindow(_hwnd); } catch { }
                    }
                };
                _guardTimer.Start();

                if (_parentPid > 0)
                {
                    _parentTimer = new DispatcherTimer();
                    _parentTimer.Interval = TimeSpan.FromSeconds(2);
                    _parentTimer.Tick += delegate
                    {
                        bool alive = false;
                        try
                        {
                            Process p = Process.GetProcessById(_parentPid);
                            alive = p != null && !p.HasExited;
                        }
                        catch { alive = false; }
                        if (!alive)
                        {
                            _allowClose = true;
                            _parentTimer.Stop();
                            try { Close(); } catch { }
                            try { Application.Current.Shutdown(); } catch { }
                        }
                    };
                    _parentTimer.Start();
                }
            }
            catch { }
        }

        private IntPtr KeyboardProc(int nCode, IntPtr wParam, IntPtr lParam)
        {
            try
            {
                if (nCode >= 0 && !_allowClose)
                {
                    KBDLLHOOKSTRUCT info = (KBDLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(KBDLLHOOKSTRUCT));
                    uint vk = info.vkCode;
                    bool alt = (info.flags & LLKHF_ALTDOWN) != 0 || (GetAsyncKeyState(VK_MENU) & 0x8000) != 0;
                    bool ctrl = (GetAsyncKeyState(VK_CONTROL) & 0x8000) != 0;
                    bool block = false;
                    if (vk == VK_LWIN || vk == VK_RWIN) block = true; // Win+D, Win+M, Win+Tab, Win+L...
                    else if (alt && (vk == VK_F4 || vk == VK_TAB || vk == VK_ESCAPE)) block = true;
                    else if (ctrl && vk == VK_ESCAPE) block = true; // Ctrl+Esc, Ctrl+Shift+Esc
                    if (block) return new IntPtr(1);
                }
            }
            catch { }
            return CallNextHookEx(_hook, nCode, wParam, lParam);
        }

        private void OnClosing(object sender, System.ComponentModel.CancelEventArgs e)
        {
            if (!_allowClose && !Environment.HasShutdownStarted)
            {
                e.Cancel = true;
                MakeFullscreen();
                return;
            }
            try
            {
                if (_hook != IntPtr.Zero)
                {
                    UnhookWindowsHookEx(_hook);
                    _hook = IntPtr.Zero;
                }
            }
            catch { }
        }

        private void OnStateChanged(object sender, EventArgs e)
        {
            if (_allowClose) return;
            if (WindowState == WindowState.Minimized)
            {
                WindowState = WindowState.Normal;
            }
            MakeFullscreen();
        }

        private void OnDeactivated(object sender, EventArgs e)
        {
            if (_allowClose) return;
            MakeFullscreen();
            try { Activate(); } catch { }
        }
    }

    public class AlarmCanvas : FrameworkElement
    {
        private readonly DateTime _start = DateTime.UtcNow;
        private DateTime _lastFrame = DateTime.MinValue;

        public AlarmCanvas()
        {
            Focusable = true;
            IsHitTestVisible = true;
            Loaded += delegate { CompositionTarget.Rendering += OnRendering; };
            Unloaded += delegate { CompositionTarget.Rendering -= OnRendering; };
        }

        private void OnRendering(object sender, EventArgs e)
        {
            DateTime now = DateTime.UtcNow;
            if ((now - _lastFrame).TotalMilliseconds < 33) return;
            _lastFrame = now;
            InvalidateVisual();
        }

        private static Color C(byte a, byte r, byte g, byte b)
        {
            return Color.FromArgb(a, r, g, b);
        }

        protected override void OnRender(DrawingContext dc)
        {
            double w = ActualWidth;
            double h = ActualHeight;
            if (w <= 1 || h <= 1) return;
            double t = (DateTime.UtcNow - _start).TotalSeconds;
            dc.DrawRectangle(new SolidColorBrush(Color.FromRgb(10, 0, 4)), null, new Rect(0, 0, w, h));
            Point c = new Point(w / 2.0, h / 2.0);
            double side = Math.Min(w, h);
            double radius = side * 0.40;
            double dpi = 1.0;
            try { dpi = VisualTreeHelper.GetDpi(this).PixelsPerDip; } catch { }

            // Halo rojo de fondo
            var halo = new RadialGradientBrush();
            halo.GradientOrigin = new Point(0.5, 0.5);
            halo.Center = new Point(0.5, 0.5);
            halo.RadiusX = 0.5;
            halo.RadiusY = 0.5;
            halo.GradientStops.Add(new GradientStop(C(150, 255, 40, 80), 0.0));
            halo.GradientStops.Add(new GradientStop(C(70, 255, 40, 80), 0.35));
            halo.GradientStops.Add(new GradientStop(C(0, 120, 0, 20), 0.75));
            dc.DrawEllipse(halo, null, c, side * 0.74, side * 0.74);

            // Anillos exteriores giratorios
            Pen ringPen = new Pen(new SolidColorBrush(C(190, 255, 80, 110)), Math.Max(2.0, side * 0.006));
            Pen arcPen = new Pen(new SolidColorBrush(C(110, 255, 150, 120)), Math.Max(1.0, side * 0.003));
            for (int i = 0; i < 3; i++)
            {
                double rr = radius * (1.18 + i * 0.14);
                double angle = t * (i % 2 == 0 ? 0.5 : -0.35) + i * 1.1;
                DrawArc(dc, ringPen, c, rr, angle, 0.9);
                DrawArc(dc, arcPen, c, rr, angle + Math.PI, 0.55);
            }

            // Anillo de marcas
            Pen tickPen = new Pen(new SolidColorBrush(C(120, 255, 100, 130)), Math.Max(1.0, side * 0.002));
            for (int i = 0; i < 72; i++)
            {
                double a = i * Math.PI * 2 / 72.0;
                double r1 = radius * 1.10;
                double r2 = radius * (i % 6 == 0 ? 1.16 : 1.135);
                dc.DrawLine(
                    tickPen,
                    new Point(c.X + Math.Cos(a) * r1, c.Y + Math.Sin(a) * r1),
                    new Point(c.X + Math.Cos(a) * r2, c.Y + Math.Sin(a) * r2)
                );
            }

            // Esfera gigante roja
            var sphere = new RadialGradientBrush();
            sphere.GradientOrigin = new Point(0.38, 0.34);
            sphere.Center = new Point(0.5, 0.5);
            sphere.RadiusX = 0.5;
            sphere.RadiusY = 0.5;
            sphere.GradientStops.Add(new GradientStop(Color.FromRgb(255, 190, 190), 0.0));
            sphere.GradientStops.Add(new GradientStop(Color.FromRgb(255, 60, 95), 0.22));
            sphere.GradientStops.Add(new GradientStop(Color.FromRgb(190, 12, 50), 0.55));
            sphere.GradientStops.Add(new GradientStop(Color.FromRgb(50, 0, 14), 0.86));
            sphere.GradientStops.Add(new GradientStop(Color.FromRgb(15, 0, 6), 1.0));
            Pen rim = new Pen(new SolidColorBrush(C(230, 255, 170, 180)), Math.Max(2.0, side * 0.005));
            dc.DrawEllipse(sphere, rim, c, radius, radius);

            // Brillo interior pulsante
            double pulse = 0.5 + 0.5 * Math.Sin(t * 4.2);
            var core = new RadialGradientBrush();
            core.GradientOrigin = new Point(0.5, 0.5);
            core.Center = new Point(0.5, 0.5);
            core.GradientStops.Add(new GradientStop(C((byte)(170 + 60 * pulse), 255, 230, 230), 0.0));
            core.GradientStops.Add(new GradientStop(C(0, 255, 80, 110), 1.0));
            dc.DrawEllipse(core, null, new Point(c.X - radius * 0.18, c.Y - radius * 0.20), radius * (0.42 + 0.05 * pulse), radius * (0.30 + 0.04 * pulse));

            Pen inner = new Pen(new SolidColorBrush(C(170, 255, 200, 200)), Math.Max(1.0, side * 0.003));
            dc.DrawEllipse(null, inner, c, radius * 0.58, radius * 0.58);

            // Texto HUD discreto
            FormattedText title = new FormattedText(
                "XARMAN // ACCESO RESTRINGIDO",
                CultureInfo.InvariantCulture,
                FlowDirection.LeftToRight,
                new Typeface("Consolas"),
                Math.Max(16.0, side * 0.028),
                new SolidColorBrush(C(220, 255, 160, 170)),
                dpi
            );
            dc.DrawText(title, new Point(24, h - 76));
            FormattedText sub = new FormattedText(
                "AUTORIZACION REQUERIDA DESDE EL CELULAR",
                CultureInfo.InvariantCulture,
                FlowDirection.LeftToRight,
                new Typeface("Consolas"),
                Math.Max(11.0, side * 0.017),
                new SolidColorBrush(C(170, 255, 130, 140)),
                dpi
            );
            dc.DrawText(sub, new Point(24, h - 42));
        }

        private static void DrawArc(DrawingContext dc, Pen pen, Point c, double r, double start, double sweep)
        {
            var geo = new StreamGeometry();
            using (StreamGeometryContext ctx = geo.Open())
            {
                Point p0 = new Point(c.X + Math.Cos(start) * r, c.Y + Math.Sin(start) * r);
                Point p1 = new Point(c.X + Math.Cos(start + sweep) * r, c.Y + Math.Sin(start + sweep) * r);
                ctx.BeginFigure(p0, false, false);
                ctx.ArcTo(p1, new Size(r, r), 0, sweep > Math.PI, SweepDirection.Clockwise, true, true);
            }
            dc.DrawGeometry(null, pen, geo);
        }
    }
}
