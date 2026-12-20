using System;
using System.Net;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows;
using System.Windows.Input;
using System.Windows.Media;

namespace XarmanOrbUI
{
    /// <summary>
    /// Orbe 3D flotante de XARMAN: esfera de vidrio con nucleo animado, anillos
    /// HUD, bisel metalico giratorio y halo exterior. Se dibuja en una ventana
    /// WPF transparente y sin marco (solo se ve la esfera).
    /// </summary>
    public class XarmanOrb : FrameworkElement
    {
        public const double BoxSize = 220.0;
        public const double Center = 110.0;
        public const double SphereR = 82.0;

        private struct RGB
        {
            public double R, G, B;
            public RGB(double r, double g, double b) { R = r; G = g; B = b; }
        }

        private volatile string _activity = "idle";
        private volatile bool _awaiting = false;
        private volatile bool _pending = false;
        private volatile bool _handsFree = true;
        private volatile bool _recording = false;
        private volatile bool _mainConnected = true;
        private volatile bool _hasConnection = true;
        private volatile bool _hover = false;
        private volatile bool _mainBackground = false;
        private volatile bool _dismissed = false;

        private const string MainWindowTitle = "XARMAN \u2014 Asistente Personal";

        private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
        [DllImport("user32.dll")] private static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lParam);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowText(IntPtr hWnd, StringBuilder sb, int max);
        [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hWnd);
        [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();

        /// <summary>
        /// El orbe se muestra siempre que la ventana principal de XARMAN no este en primer plano
        /// (minimizada, tapada por otra app o el usuario este en YouTube, Steam, etc.).
        /// Solo se oculta cuando XARMAN IA esta en primer plano (ya se ve alli el HUD).
        /// </summary>
        public bool ShouldShow
        {
            get { return _pollStarted && _mainBackground && !_dismissed; }
        }

        /// <summary>Oculta el orbe hasta que el usuario vuelva a XARMAN IA y salga otra vez.</summary>
        public void Dismiss()
        {
            _dismissed = true;
        }

        private bool _testMode = false;
        private string _testKey = "idle";
        private double _testTime = 0.0;

        private double _time = 0.0;
        private DateTime _start = DateTime.UtcNow;
        private DateTime _lastFrame = DateTime.MinValue;
        private DateTime _lastPollOk = DateTime.UtcNow;
        private bool _pollStarted = false;
        private string _baseUrl = "";
        private string _token = "";
        private Timer _pollTimer;
        private int _pollBusy = 0;

        private bool _themeInit = false;
        private string _animKey = "idle";
        private double _blend = 1.0;
        private RGB _fromP, _fromA, _toP, _toA;
        private double _fromE, _fromS, _toE, _toS;

        public XarmanOrb()
        {
            this.Cursor = Cursors.Hand;
            this.Width = BoxSize;
            this.Height = BoxSize;
            this.Focusable = false;
            this.MouseEnter += delegate { _hover = true; };
            this.MouseLeave += delegate { _hover = false; };
            this.Loaded += OnLoaded;
            this.Unloaded += OnUnloaded;
        }

        public void SetServer(string baseUrl, string token)
        {
            _baseUrl = baseUrl ?? "";
            _token = token ?? "";
        }

        public void StartPolling()
        {
            if (_pollStarted || _testMode) return;
            _pollStarted = true;
            _lastPollOk = DateTime.UtcNow;
            _pollTimer = new Timer(PollOnce, null, 0, 250);
        }

        public bool ServerLost
        {
            get
            {
                if (!_pollStarted) return false;
                return (DateTime.UtcNow - _lastPollOk).TotalSeconds > 25.0;
            }
        }

        private void OnLoaded(object sender, RoutedEventArgs e)
        {
            CompositionTarget.Rendering += OnRendering;
        }

        private void OnUnloaded(object sender, RoutedEventArgs e)
        {
            CompositionTarget.Rendering -= OnRendering;
        }

        private void OnRendering(object sender, EventArgs e)
        {
            if (_testMode) return;
            DateTime now = DateTime.UtcNow;
            if ((now - _lastFrame).TotalMilliseconds < 30.0) return;
            _lastFrame = now;
            _time = (now - _start).TotalSeconds;
            InvalidateVisual();
        }

        private static bool ComputeMainInBackground()
        {
            IntPtr fg = GetForegroundWindow();
            bool mainExists = false;
            bool mainIsForeground = false;
            EnumWindows(delegate(IntPtr h, IntPtr l)
            {
                if (!IsWindowVisible(h)) return true;
                StringBuilder sb = new StringBuilder(256);
                GetWindowText(h, sb, 256);
                if (sb.ToString() != MainWindowTitle) return true;
                mainExists = true;
                if (h == fg) mainIsForeground = true;
                return true;
            }, IntPtr.Zero);
            // Visible si XARMAN existe pero NO esta en primer plano (minimizada o usando otra app).
            return mainExists && !mainIsForeground;
        }

        private void UpdateMainWindowState()
        {
            bool inBackground = ComputeMainInBackground();
            // Si el usuario oculto el orbe manualmente, se habilita de nuevo al volver a XARMAN.
            if (!inBackground && _dismissed) _dismissed = false;
            _mainBackground = inBackground;
        }

        private void PollOnce(object state)
        {
            if (Interlocked.Exchange(ref _pollBusy, 1) == 1) return;
            try
            {
                try { UpdateMainWindowState(); } catch { }
                string url = _baseUrl + "/api/orb-state?token=" + Uri.EscapeDataString(_token ?? "");
                string s;
                using (WebClient wc = new WebClient())
                {
                    wc.Proxy = null;
                    wc.Encoding = System.Text.Encoding.UTF8;
                    s = wc.DownloadString(url);
                }
                string[] p = s.Trim().Split('|');
                if (p.Length >= 7)
                {
                    _activity = p[0];
                    _awaiting = p[1] == "1";
                    _pending = p[2] == "1";
                    _handsFree = p[4] == "1";
                    _recording = p[5] == "1";
                    _mainConnected = p[6] == "1";
                    _hasConnection = true;
                    _lastPollOk = DateTime.UtcNow;
                }
            }
            catch
            {
                if ((DateTime.UtcNow - _lastPollOk).TotalSeconds > 4.0)
                {
                    _hasConnection = false;
                    _mainConnected = false;
                }
            }
            finally
            {
                Interlocked.Exchange(ref _pollBusy, 0);
            }
        }

        public void OpenMain()
        {
            if (_testMode || string.IsNullOrEmpty(_baseUrl)) return;
            string url = _baseUrl + "/api/windows/show-main";
            string token = _token ?? "";
            ThreadPool.QueueUserWorkItem(delegate
            {
                try
                {
                    HttpWebRequest req = (HttpWebRequest)WebRequest.Create(url);
                    req.Method = "POST";
                    req.Headers["X-Xarman-Token"] = token;
                    req.ContentLength = 0;
                    req.Timeout = 5000;
                    using (WebResponse resp = req.GetResponse()) { }
                }
                catch { }
            });
        }

        protected override void OnMouseLeftButtonUp(MouseButtonEventArgs e)
        {
            base.OnMouseLeftButtonUp(e);
            OpenMain();
            e.Handled = true;
        }

        protected override HitTestResult HitTestCore(PointHitTestParameters p)
        {
            double dx = p.HitPoint.X - Center;
            double dy = p.HitPoint.Y - Center;
            if (dx * dx + dy * dy <= (SphereR + 4.0) * (SphereR + 4.0))
                return new PointHitTestResult(this, p.HitPoint);
            return null;
        }

        /// <summary>Modo sin ventana para generar capturas de prueba del diseno.</summary>
        public void SetTestFrame(string key, double time)
        {
            _testMode = true;
            _testKey = key;
            _testTime = time;
            InvalidateVisual();
        }

        // ------------------------------------------------------------------
        // Temas y transiciones
        // ------------------------------------------------------------------

        private void ThemeFor(string key, out RGB primary, out RGB accent, out double energy, out double speed)
        {
            switch (key)
            {
                case "listening":
                    primary = new RGB(45, 255, 176); accent = new RGB(0, 212, 255); energy = 0.62; speed = 1.0; break;
                case "thinking":
                    primary = new RGB(138, 120, 255); accent = new RGB(0, 212, 255); energy = 0.36; speed = 1.25; break;
                case "acting":
                    primary = new RGB(255, 154, 46); accent = new RGB(255, 220, 120); energy = 0.52; speed = 1.15; break;
                case "speaking":
                    primary = new RGB(0, 212, 255); accent = new RGB(126, 234, 255); energy = 1.0; speed = 1.2; break;
                case "error":
                    primary = new RGB(255, 68, 102); accent = new RGB(255, 160, 120); energy = 0.26; speed = 1.0; break;
                case "sleep":
                    primary = new RGB(64, 132, 180); accent = new RGB(40, 90, 140); energy = 0.08; speed = 0.4; break;
                default:
                    primary = new RGB(0, 212, 255); accent = new RGB(255, 154, 46); energy = 0.16; speed = 0.85; break;
            }
        }

        private string EffectiveKey()
        {
            if (!_hasConnection || !_mainConnected) return "sleep";
            string act = _activity ?? "idle";
            if (act == "idle" && (_awaiting || _pending)) return "listening";
            if (act == "listening" || act == "thinking" || act == "acting" || act == "speaking" || act == "error") return act;
            return "idle";
        }

        private void ResolveTheme(out RGB primary, out RGB accent, out double energy, out double speed)
        {
            if (_testMode)
            {
                ThemeFor(_testKey, out primary, out accent, out energy, out speed);
                return;
            }
            string key = EffectiveKey();
            RGB tp, ta; double te, ts;
            ThemeFor(key, out tp, out ta, out te, out ts);
            if (!_themeInit)
            {
                _themeInit = true;
                _animKey = key;
                _fromP = _toP = tp; _fromA = _toA = ta; _fromE = _toE = te; _fromS = _toS = ts;
                _blend = 1.0;
            }
            else if (key != _animKey)
            {
                double k = Smooth(_blend);
                _fromP = MixRGB(_fromP, _toP, k);
                _fromA = MixRGB(_fromA, _toA, k);
                _fromE = _fromE + (_toE - _fromE) * k;
                _fromS = _fromS + (_toS - _fromS) * k;
                _toP = tp; _toA = ta; _toE = te; _toS = ts;
                _animKey = key;
                _blend = 0.0;
            }
            _blend = Math.Min(1.0, _blend + 0.055);
            double kb = Smooth(_blend);
            primary = MixRGB(_fromP, _toP, kb);
            accent = MixRGB(_fromA, _toA, kb);
            energy = _fromE + (_toE - _fromE) * kb;
            speed = _fromS + (_toS - _fromS) * kb;
        }

        private static double Smooth(double k)
        {
            return k * k * (3.0 - 2.0 * k);
        }

        private static RGB MixRGB(RGB a, RGB b, double k)
        {
            return new RGB(a.R + (b.R - a.R) * k, a.G + (b.G - a.G) * k, a.B + (b.B - a.B) * k);
        }

        private static Color Col(RGB c, double alpha)
        {
            int a = (int)Math.Round(Math.Max(0.0, Math.Min(1.0, alpha)) * 255.0);
            int r = (int)Math.Round(Math.Max(0.0, Math.Min(255.0, c.R)));
            int g = (int)Math.Round(Math.Max(0.0, Math.Min(255.0, c.G)));
            int b = (int)Math.Round(Math.Max(0.0, Math.Min(255.0, c.B)));
            return Color.FromArgb((byte)a, (byte)r, (byte)g, (byte)b);
        }

        private static Color WhiteCol(double alpha)
        {
            return Col(new RGB(255, 255, 255), alpha);
        }

        private static GradientStop GS(double offset, Color c)
        {
            return new GradientStop(c, offset);
        }

        private static Brush Radial(double ox, double oy, params GradientStop[] stops)
        {
            RadialGradientBrush b = new RadialGradientBrush();
            b.Center = new Point(0.5, 0.5);
            b.GradientOrigin = new Point(ox, oy);
            b.RadiusX = 0.5;
            b.RadiusY = 0.5;
            for (int i = 0; i < stops.Length; i++) b.GradientStops.Add(stops[i]);
            b.Freeze();
            return b;
        }

        private static Pen PenOf(Color c, double width)
        {
            SolidColorBrush sb = new SolidColorBrush(c);
            sb.Freeze();
            Pen p = new Pen(sb, width);
            p.StartLineCap = PenLineCap.Round;
            p.EndLineCap = PenLineCap.Round;
            p.Freeze();
            return p;
        }

        private static StreamGeometry ArcGeom(double cx, double cy, double r, double a0, double sweep)
        {
            double a1 = a0 + sweep;
            Point p0 = new Point(cx + r * Math.Cos(a0), cy + r * Math.Sin(a0));
            Point p1 = new Point(cx + r * Math.Cos(a1), cy + r * Math.Sin(a1));
            StreamGeometry g = new StreamGeometry();
            using (StreamGeometryContext ctx = g.Open())
            {
                ctx.BeginFigure(p0, false, false);
                ctx.ArcTo(
                    p1,
                    new Size(r, r),
                    0,
                    Math.Abs(sweep) > Math.PI,
                    sweep >= 0 ? SweepDirection.Clockwise : SweepDirection.Counterclockwise,
                    true,
                    false);
            }
            g.Freeze();
            return g;
        }

        private static void DrawGlowArc(DrawingContext dc, double cx, double cy, double r, double a0, double sweep, RGB color, double width, double alpha)
        {
            StreamGeometry g = ArcGeom(cx, cy, r, a0, sweep);
            dc.DrawGeometry(null, PenOf(Col(color, alpha * 0.12), width * 4.5), g);
            dc.DrawGeometry(null, PenOf(Col(color, alpha * 0.26), width * 2.2), g);
            dc.DrawGeometry(null, PenOf(Col(color, alpha), width), g);
        }

        private static void DrawDashedRing(DrawingContext dc, double cx, double cy, double r, int dashes, double duty, double phase, Color color, double width)
        {
            double step = Math.PI * 2.0 / dashes;
            double len = step * duty;
            Pen pen = PenOf(color, width);
            for (int i = 0; i < dashes; i++)
            {
                dc.DrawGeometry(null, pen, ArcGeom(cx, cy, r, phase + i * step, len));
            }
        }

        // ------------------------------------------------------------------
        // Dibujo del orbe
        // ------------------------------------------------------------------

        protected override void OnRender(DrawingContext dc)
        {
            double t = _testMode ? _testTime : _time;
            RGB primary, accent;
            double energy, speed;
            ResolveTheme(out primary, out accent, out energy, out speed);

            bool sleeping = _testMode ? (_testKey == "sleep") : (!_hasConnection || !_mainConnected);
            double hov = _hover ? 1.0 : 0.0;
            double T = t * (0.55 + 0.45 * speed);
            double e2 = sleeping ? 0.10 : energy;
            string key = _testMode ? _testKey : _animKey;

            double cx = Center;
            double cy = Center;
            double R = SphereR;

            // 1) Halo exterior (flota sobre cualquier ventana)
            double haloR = R * 1.28;
            dc.DrawEllipse(
                Radial(
                    0.5, 0.5,
                    GS(0.0, Col(primary, 0.0)),
                    GS(0.58, Col(primary, 0.0)),
                    GS(0.70, Col(primary, (sleeping ? 0.10 : 0.24) + 0.06 * hov + 0.04 * e2)),
                    GS(0.84, Col(primary, (sleeping ? 0.04 : 0.09) + 0.02 * hov)),
                    GS(1.0, Col(primary, 0.0))),
                null,
                new Point(cx, cy),
                haloR,
                haloR);

            // 2) Cuerpo de la esfera (volumen oscuro)
            dc.DrawEllipse(
                Radial(
                    0.36, 0.28,
                    GS(0.0, Color.FromRgb(22, 74, 122)),
                    GS(0.40, Color.FromRgb(8, 32, 62)),
                    GS(0.78, Color.FromRgb(3, 12, 26)),
                    GS(1.0, Color.FromRgb(1, 5, 12))),
                null,
                new Point(cx, cy),
                R,
                R);

            dc.PushClip(new EllipseGeometry(new Point(cx, cy), R, R));

            // Luz interna de energia (volumen 3D)
            dc.DrawEllipse(
                Radial(
                    0.42, 0.38,
                    GS(0.0, Col(primary, sleeping ? 0.24 : 0.50 + 0.12 * e2 + 0.05 * hov)),
                    GS(0.44, Col(primary, sleeping ? 0.10 : 0.22 + 0.05 * e2)),
                    GS(1.0, Col(primary, 0.02))),
                null,
                new Point(cx, cy),
                R,
                R);

            // 3) Anillos HUD animados
            double dimA = sleeping ? 0.55 : 1.0;

            DrawDashedRing(dc, cx, cy, R * 0.925, 30, 0.30, T * 0.10, Col(primary, 0.24 * dimA), 1.05);

            for (int i = 0; i < 60; i++)
            {
                bool longTick = i % 5 == 0;
                double a = (i / 60.0) * Math.PI * 2.0 - T * 0.06;
                double r1 = R * (longTick ? 0.862 : 0.886);
                double r2 = R * 0.925;
                dc.DrawLine(
                    PenOf(Col(primary, (longTick ? 0.42 : 0.16) * dimA), longTick ? 1.25 : 0.8),
                    new Point(cx + Math.Cos(a) * r1, cy + Math.Sin(a) * r1),
                    new Point(cx + Math.Cos(a) * r2, cy + Math.Sin(a) * r2));
            }

            double segLen = key == "thinking" ? 0.72 : 0.42;
            for (int i = 0; i < 4; i++)
            {
                double start = T * 0.34 + i * (Math.PI / 2.0);
                DrawGlowArc(dc, cx, cy, R * 0.80, start, segLen, primary, 2.1, 0.62 * dimA);
            }

            dc.DrawEllipse(null, PenOf(Col(accent, 0.32 * dimA), 1.1), new Point(cx, cy), R * 0.615, R * 0.615);
            for (int i = 0; i < 3; i++)
            {
                double a = i * (Math.PI * 2.0 / 3.0) - T * 0.42;
                double nx = cx + Math.Cos(a) * R * 0.615;
                double ny = cy + Math.Sin(a) * R * 0.615;
                double nr = R * 0.085;
                dc.DrawEllipse(
                    Radial(
                        0.5, 0.5,
                        GS(0.0, Col(accent, 0.85 * dimA)),
                        GS(0.35, Col(accent, 0.35 * dimA)),
                        GS(1.0, Col(accent, 0.0))),
                    null,
                    new Point(nx, ny),
                    nr,
                    nr);
                dc.DrawEllipse(new SolidColorBrush(Col(accent, 0.95 * dimA)), null, new Point(nx, ny), 2.5, 2.5);
            }

            // Corona de barras (energia / voz)
            int bars = 48;
            double barBase = R * 0.435;
            double barMax = R * (0.10 + 0.34 * e2);
            if (key == "idle") barMax *= 0.55;
            for (int i = 0; i < bars; i++)
            {
                double a = (i / (double)bars) * Math.PI * 2.0 + T * 0.28;
                double w1 =
                    Math.Sin(i * 0.55 + t * (3.0 + e2 * 4.0)) * 0.5 +
                    Math.Sin(i * 1.3 - t * 2.1) * 0.3 +
                    Math.Sin(t * 1.4 + i) * 0.2;
                double w01 = Math.Max(0.0, Math.Min(1.0, w1 * 0.5 + 0.5));
                double len = R * 0.022 + barMax * w01;
                double r1 = barBase;
                double r2 = barBase + len;
                double alpha = (key == "idle" || sleeping ? 0.42 : 0.82) * dimA;
                dc.DrawLine(
                    PenOf(Col(primary, alpha), 2.3),
                    new Point(cx + Math.Cos(a) * r1, cy + Math.Sin(a) * r1),
                    new Point(cx + Math.Cos(a) * r2, cy + Math.Sin(a) * r2));
            }

            if (key == "acting")
            {
                for (int i = 0; i < 3; i++)
                {
                    double a = i * (Math.PI * 2.0 / 3.0) - t * 1.9;
                    DrawGlowArc(dc, cx, cy, R * 0.735, a, 0.55, accent, 2.0, 0.85);
                }
            }

            // Nucleo
            double pulseSpeed =
                key == "thinking" ? 4.2 :
                key == "speaking" ? 5.5 :
                key == "listening" ? 3.2 :
                key == "acting" ? 4.8 :
                sleeping ? 1.1 : 1.6;
            double pulseAmp = sleeping ? 0.012 : (key == "idle" ? 0.035 : 0.06);
            double coreR = R * (0.235 + Math.Sin(t * pulseSpeed) * pulseAmp);

            double bloomR = coreR * 2.55;
            dc.DrawEllipse(
                Radial(
                    0.5, 0.5,
                    GS(0.0, Col(primary, sleeping ? 0.30 : 0.50 + 0.10 * e2)),
                    GS(0.42, Col(primary, 0.16)),
                    GS(1.0, Col(primary, 0.0))),
                null,
                new Point(cx, cy),
                bloomR,
                bloomR);

            dc.DrawEllipse(
                Radial(
                    0.34, 0.28,
                    GS(0.0, Col(new RGB(238, 253, 255), 0.98)),
                    GS(0.26, Col(primary, 0.95)),
                    GS(0.70, Col(primary, 0.42)),
                    GS(1.0, Col(new RGB(2, 12, 28), 0.95))),
                null,
                new Point(cx, cy),
                coreR,
                coreR);

            dc.DrawEllipse(null, PenOf(WhiteCol(0.42), 1.1), new Point(cx, cy), coreR * 0.62, coreR * 0.62);

            if (key == "thinking")
            {
                DrawDashedRing(dc, cx, cy, coreR * 0.86, 16, 0.45, t * 2.6, Col(accent, 0.95), 1.9);
            }

            dc.DrawEllipse(
                Radial(
                    0.5, 0.5,
                    GS(0.0, Col(accent, 0.65)),
                    GS(0.5, Col(accent, 0.18)),
                    GS(1.0, Col(accent, 0.0))),
                null,
                new Point(cx, cy),
                coreR * 0.34,
                coreR * 0.34);
            dc.DrawEllipse(new SolidColorBrush(Col(accent, 0.98)), null, new Point(cx, cy), R * 0.034, R * 0.034);

            // 4) Capas de vidrio (dentro de la esfera)
            dc.DrawEllipse(
                Radial(
                    0.5, 0.5,
                    GS(0.0, Col(new RGB(0, 4, 14), 0.0)),
                    GS(0.62, Col(new RGB(0, 4, 14), 0.0)),
                    GS(0.84, Col(new RGB(0, 4, 14), 0.48)),
                    GS(1.0, Col(new RGB(0, 2, 8), 0.90))),
                null,
                new Point(cx, cy),
                R,
                R);

            dc.DrawEllipse(
                Radial(
                    0.5, 0.5,
                    GS(0.0, Col(accent, sleeping ? 0.10 : 0.24)),
                    GS(0.6, Col(accent, 0.08)),
                    GS(1.0, Col(accent, 0.0))),
                null,
                new Point(cx - R * 0.02, cy + R * 0.56),
                R * 0.60,
                R * 0.24);

            dc.PushTransform(new RotateTransform(-24.0, cx, cy));
            dc.DrawEllipse(
                Radial(
                    0.45, 0.45,
                    GS(0.0, WhiteCol(0.46 + 0.06 * hov)),
                    GS(0.48, WhiteCol(0.14)),
                    GS(1.0, WhiteCol(0.0))),
                null,
                new Point(cx - R * 0.30, cy - R * 0.48),
                R * 0.42,
                R * 0.18);
            dc.DrawEllipse(
                Radial(
                    0.5, 0.5,
                    GS(0.0, WhiteCol(0.86)),
                    GS(0.55, WhiteCol(0.2)),
                    GS(1.0, WhiteCol(0.0))),
                null,
                new Point(cx - R * 0.46, cy - R * 0.52),
                R * 0.14,
                R * 0.065);
            dc.Pop();

            // Arco de cristal en el borde superior-izquierdo (sensacion de cupula)
            DrawGlowArc(dc, cx - R * 0.03, cy - R * 0.03, R * 0.875, -2.86, 1.45, new RGB(200, 240, 255), 1.5, 0.30);

            dc.Pop();

            // 5) Bisel y reflejos metalicos giratorios (borde 3D)
            dc.DrawEllipse(null, PenOf(Col(primary, sleeping ? 0.16 : 0.26), 1.2), new Point(cx, cy), R, R);
            DrawGlowArc(dc, cx, cy, R - 0.5, -2.72, 1.35, new RGB(215, 248, 255), 1.3, sleeping ? 0.35 : 0.62);

            double roll = T * 0.55;
            DrawGlowArc(dc, cx, cy, R + 0.8, roll, 1.15, primary, 1.8, sleeping ? 0.45 : 0.92);
            DrawGlowArc(dc, cx, cy, R + 0.8, roll + Math.PI * 1.02, 0.85, accent, 1.5, sleeping ? 0.35 : 0.75);
            DrawGlowArc(dc, cx, cy, R - 0.4, 0.55, 2.05, accent, 1.5, sleeping ? 0.18 : 0.42);
        }
    }

    /// <summary>Ventana del orbe: sin activacion, fuera de Alt+Tab y con recorte circular.</summary>
    public static class OrbWindowSetup
    {
        [DllImport("user32.dll")] private static extern int GetWindowLong(IntPtr hWnd, int nIndex);
        [DllImport("user32.dll")] private static extern int SetWindowLong(IntPtr hWnd, int nIndex, int dwNewLong);
        [DllImport("user32.dll")] private static extern int SetWindowRgn(IntPtr hWnd, IntPtr hRgn, bool bRedraw);
        [DllImport("gdi32.dll")] private static extern IntPtr CreateEllipticRgn(int x1, int y1, int x2, int y2);
        [DllImport("user32.dll")] private static extern uint GetDpiForWindow(IntPtr hwnd);

        public static void Apply(IntPtr hwnd, double centerDip, double radiusDip)
        {
            try
            {
                int ex = GetWindowLong(hwnd, -20);
                ex |= 0x00000080;   // WS_EX_TOOLWINDOW: fuera de Alt+Tab
                ex |= 0x08000000;   // WS_EX_NOACTIVATE: no roba el foco al hacer clic
                ex &= ~0x00040000;  // sin WS_EX_APPWINDOW
                SetWindowLong(hwnd, -20, ex);

                double scale = 1.0;
                uint dpi = 0;
                try { dpi = GetDpiForWindow(hwnd); } catch { }
                if (dpi > 0) scale = dpi / 96.0;
                int cx = (int)Math.Round(centerDip * scale);
                int rad = (int)Math.Round(radiusDip * scale);
                IntPtr rgn = CreateEllipticRgn(cx - rad, cx - rad, cx + rad, cx + rad);
                if (rgn != IntPtr.Zero) SetWindowRgn(hwnd, rgn, true);
            }
            catch { }
        }
    }
}
