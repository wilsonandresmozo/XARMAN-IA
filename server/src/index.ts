import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import path from "node:path";
import { sendMessage } from "./agent";
import { classifyAddressing } from "./gate";
import {
  addSseClient,
  closeAllEvents,
  removeSseClient,
  respondPermission,
  sseClientCount,
  type PermissionDecision,
} from "./events";
import {
  APP_VERSION,
  keyNameFor,
  normalizeSettings,
  providerPresets,
  Store,
  type AppSettings,
} from "./state";
import { synthesizeSpeech, transcribeAudio, warmupLocalTts, warmupLocalWhisper } from "./voice";

const HOST = "127.0.0.1";
const PORT = Number(process.env.XARMAN_PORT || 4765);
const SESSION_TOKEN = randomBytes(24).toString("hex");
const DIST_DIR = path.resolve(__dirname, "..", "dist");
const ARGS = new Set(process.argv.slice(2));
const NO_OPEN = ARGS.has("--no-open") || process.env.XARMAN_NO_OPEN === "1";

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".map": "application/json",
  ".txt": "text/plain; charset=utf-8",
};

const store = new Store();
let busy = false;

// Al cerrar la última ventana de Xarman, el núcleo local se apaga solo tras unos segundos.
const IDLE_SHUTDOWN_MS = 20_000;
let shutdownTimer: NodeJS.Timeout | null = null;
let everConnected = false;
let mainSseCount = 0;

function cancelShutdownTimer(): void {
  if (shutdownTimer) {
    clearTimeout(shutdownTimer);
    shutdownTimer = null;
  }
}

function scheduleIdleShutdown(): void {
  if (shutdownTimer) return;
  shutdownTimer = setTimeout(() => {
    shutdownTimer = null;
    if (sseClientCount() > 0) return;
    if (busy) {
      // Hay una tarea en curso: esperamos a que termine antes de apagar.
      scheduleIdleShutdown();
      return;
    }
    console.log("[Xarman] Ventana cerrada; deteniendo el núcleo local.");
    shutdown();
  }, IDLE_SHUTDOWN_MS);
}

function sendJson(res: ServerResponse, status: number, data: unknown): void {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(body);
}

function isAuthorized(req: IncomingMessage, url: URL): boolean {
  const header = req.headers["x-xarman-token"];
  if (typeof header === "string" && header === SESSION_TOKEN) return true;
  return url.searchParams.get("token") === SESSION_TOKEN;
}

function readBody(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let done = false;
    req.on("data", (chunk: Buffer) => {
      if (done) return;
      total += chunk.length;
      if (total > maxBytes) {
        done = true;
        reject(new HttpError(413, "El cuerpo de la solicitud es demasiado grande."));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (!done) {
        done = true;
        resolve(Buffer.concat(chunks));
      }
    });
    req.on("error", (err) => {
      if (!done) {
        done = true;
        reject(err);
      }
    });
  });
}

async function readJson<T = Record<string, unknown>>(
  req: IncomingMessage,
  maxBytes = 1_000_000,
): Promise<T> {
  const buffer = await readBody(req, maxBytes);
  if (buffer.length === 0) return {} as T;
  try {
    return JSON.parse(buffer.toString("utf8")) as T;
  } catch {
    throw new HttpError(400, "JSON inválido.");
  }
}

function edgeExecutable(): string | undefined {
  const candidates = [
    path.join(process.env["ProgramFiles(x86)"] ?? "", "Microsoft", "Edge", "Application", "msedge.exe"),
    path.join(process.env.ProgramFiles ?? "", "Microsoft", "Edge", "Application", "msedge.exe"),
    path.join(process.env.LOCALAPPDATA ?? "", "Microsoft", "Edge", "Application", "msedge.exe"),
  ];
  return candidates.find((candidate) => candidate && fs.existsSync(candidate));
}

function spawnEdgeApp(url: string, extraArgs: string[] = []): void {
  const edge = edgeExecutable();
  if (edge) {
    // `cmd /C start` abre siempre una ventana visible aunque el servidor corra
    // oculto (VBS). Los flags con coma (--window-size=1360,800) viajan intactos.
    const argsList = [
      `--app=${url}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-sync",
      ...extraArgs,
    ];
    const child = spawn("cmd", ["/C", "start", "", edge, ...argsList], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    child.unref();
    return;
  }
  const fallback = spawn("cmd", ["/C", "start", "", url], {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  });
  fallback.unref();
}

function openAppWindow(): void {
  spawnEdgeApp(`http://${HOST}:${PORT}/`, ["--window-size=1360,800"]);
}

// --------------------- Mini HUD siempre visible (topmost) ---------------------

const TITLE_MAIN = "XARMAN — Asistente Personal";
const TITLE_MINI = "XARMAN MINI";
/** Diámetro (px físicos) y margen del orbe mini circular. */
const MINI_SIZE = 264;
const MINI_MARGIN = 14;

const WINDOW_HELPERS = `
Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public class XarmanWin {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lParam);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder sb, int max);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern void SwitchToThisWindow(IntPtr hWnd, bool fAltTab);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr hWnd, int X, int Y, int nWidth, int nHeight, bool bRepaint);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);
  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr hWnd, int nIndex);
  [DllImport("user32.dll")] public static extern int SetWindowLong(IntPtr hWnd, int nIndex, int dwNewLong);
  [DllImport("user32.dll")] public static extern int SetWindowRgn(IntPtr hWnd, IntPtr hRgn, bool bRedraw);
  [DllImport("gdi32.dll")] public static extern IntPtr CreateEllipticRgn(int x1, int y1, int x2, int y2);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);
  public static IntPtr Find(string title) {
    IntPtr found = IntPtr.Zero;
    EnumWindows((h, l) => {
      if (!IsWindowVisible(h)) return true;
      var sb = new StringBuilder(256);
      GetWindowText(h, sb, 256);
      if (sb.ToString() == title) { found = h; return false; }
      return true;
    }, IntPtr.Zero);
    return found;
  }
  public static int Pin(IntPtr h, int x, int y, int w, int ht) {
    MoveWindow(h, x, y, w, ht, true);
    SetWindowPos(h, new IntPtr(-1), 0, 0, 0, 0, 0x0013);
    // Windows puede ignorar HWND_TOPMOST si el proceso no está en primer plano:
    // activamos la ventanita y lo reintentamos una sola vez.
    bool activated = false;
    if ((GetWindowLong(h, -20) & 8) == 0) {
      Activate(h);
      activated = true;
      SetWindowPos(h, new IntPtr(-1), 0, 0, 0, 0, 0x0013);
    }
    if ((GetWindowLong(h, -20) & 8) == 0) return 0;
    // 2 = hubo que activarla (quien llama puede devolver el foco a la ventana principal).
    return activated ? 2 : 1;
  }
  public static bool Activate(IntPtr h) {
    if (IsIconic(h)) ShowWindow(h, 9);
    IntPtr fg = GetForegroundWindow();
    uint fgPid;
    uint fgThread = GetWindowThreadProcessId(fg, out fgPid);
    uint thisThread = GetCurrentThreadId();
    bool attached = false;
    if (fgThread != 0 && fgThread != thisThread) attached = AttachThreadInput(thisThread, fgThread, true);
    SetForegroundWindow(h);
    BringWindowToTop(h);
    if (attached) AttachThreadInput(thisThread, fgThread, false);
    if (GetForegroundWindow() != h) {
      // Alternativa cuando Windows bloquea SetForegroundWindow en segundo plano.
      SwitchToThisWindow(h, true);
    }
    return GetForegroundWindow() == h;
  }
  public static void Decorate(IntPtr h, int w, int ht) {
    // Quitamos el marco nativo (título, bordes, botones) para que el HUD llene
    // toda la ventana y luego la recortamos en círculo.
    int style = GetWindowLong(h, -16);
    if (style != 0) {
      int borderless = style & ~(0x00C00000 | 0x00040000 | 0x00020000 | 0x00010000 | 0x00080000);
      if (borderless != style) {
        SetWindowLong(h, -16, borderless);
        SetWindowPos(h, IntPtr.Zero, 0, 0, 0, 0, 0x0037);
      }
    }
    IntPtr rgn = CreateEllipticRgn(0, 0, w + 1, ht + 1);
    if (rgn != IntPtr.Zero) {
      SetWindowRgn(h, rgn, true);
    }
  }
  public static void Close(IntPtr h) {
    PostMessage(h, 0x0010, IntPtr.Zero, IntPtr.Zero);
  }
}
"@
`;

const FOCUS_MAIN_SCRIPT = `
$ErrorActionPreference='SilentlyContinue'
${WINDOW_HELPERS}
$h = [XarmanWin]::Find('${TITLE_MAIN}')
if ($h -ne [IntPtr]::Zero) {
  [void][XarmanWin]::Activate($h)
  [Console]::Out.Write('FOUND')
} else {
  [Console]::Out.Write('MISSING')
}
`;

const PIN_MINI_SCRIPT = `
$ErrorActionPreference='SilentlyContinue'
Add-Type -AssemblyName System.Windows.Forms
${WINDOW_HELPERS}
[void][XarmanWin]::SetProcessDPIAware()
$wa = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
$w = ${MINI_SIZE}
$ht = ${MINI_SIZE}
$x = $wa.Right - $w - ${MINI_MARGIN}
$y = $wa.Bottom - $ht - ${MINI_MARGIN}
$h = [IntPtr]::Zero
for ($i = 0; $i -lt 35; $i++) {
  $h = [XarmanWin]::Find('${TITLE_MINI}')
  if ($h -ne [IntPtr]::Zero) { break }
  Start-Sleep -Milliseconds 400
}
if ($h -ne [IntPtr]::Zero) {
  # Reaplicamos durante ~12 s para que Chromium no nos quite el "siempre encima" al iniciar.
  $decorated = $false
  for ($j = 0; $j -lt 14; $j++) {
    $cur = [XarmanWin]::Find('${TITLE_MINI}')
    if ($cur -ne [IntPtr]::Zero) {
      if (-not $decorated) {
        # Ventana sin marco + recorte circular (orbe 3D).
        [XarmanWin]::Decorate($cur, $w, $ht)
        $decorated = $true
      }
      $pinRes = [XarmanWin]::Pin($cur, $x, $y, $w, $ht)
      if ($pinRes -eq 2) {
        # Devolvemos el foco a la ventana principal si existía.
        $mainH = [XarmanWin]::Find('${TITLE_MAIN}')
        if ($mainH -ne [IntPtr]::Zero) { [void][XarmanWin]::Activate($mainH) }
      }
    }
    Start-Sleep -Milliseconds 900
  }
  [Console]::Out.Write('PINNED')
} else {
  [Console]::Out.Write('NO_WINDOW')
}
`;

const CLOSE_MINI_SCRIPT = `
$ErrorActionPreference='SilentlyContinue'
${WINDOW_HELPERS}
$h = [XarmanWin]::Find('${TITLE_MINI}')
if ($h -ne [IntPtr]::Zero) { [XarmanWin]::Close($h) }
`;

const EXISTING_MINI_SCRIPT = `
$ErrorActionPreference='SilentlyContinue'
${WINDOW_HELPERS}
if ([XarmanWin]::Find('${TITLE_MINI}') -ne [IntPtr]::Zero) { [Console]::Out.Write('EXISTING') } else { [Console]::Out.Write('NONE') }
`;

/** Pasa scripts largos de PowerShell codificados en UTF-16LE/base64 (evita problemas de comillas). */
function powershellEncodedArgs(script: string): string[] {
  return [
    "-NoProfile",
    "-NonInteractive",
    "-EncodedCommand",
    Buffer.from(script, "utf16le").toString("base64"),
  ];
}

function pinMiniWindow(): void {
  try {
    const child = spawn("powershell", powershellEncodedArgs(PIN_MINI_SCRIPT), {
      stdio: "ignore",
      windowsHide: true,
    });
    child.unref();
  } catch {
    /* ignorar */
  }
}

/** Cierra la ventanita/orbe mini (botón × del propio orbe). */
function closeMiniWindow(): void {
  try {
    const child = spawn("powershell", powershellEncodedArgs(CLOSE_MINI_SCRIPT), {
      stdio: "ignore",
      windowsHide: true,
    });
    child.unref();
  } catch {
    /* ignorar */
  }
}

/** Abre (o reutiliza) la ventanita mini siempre encima y la ancla abajo a la derecha. */
function openMiniWindow(): void {
  try {
    const check = spawn("powershell", powershellEncodedArgs(EXISTING_MINI_SCRIPT), {
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    });
    let out = "";
    check.stdout?.on("data", (chunk: Buffer) => {
      out += chunk.toString("utf8");
    });
    check.on("close", () => {
      if (out.includes("EXISTING")) {
        pinMiniWindow();
        return;
      }
      spawnEdgeApp(`http://${HOST}:${PORT}/?mini=1`);
      setTimeout(pinMiniWindow, 400);
    });
    check.on("error", () => {
      spawnEdgeApp(`http://${HOST}:${PORT}/?mini=1`);
      setTimeout(pinMiniWindow, 400);
    });
  } catch {
    spawnEdgeApp(`http://${HOST}:${PORT}/?mini=1`);
    setTimeout(pinMiniWindow, 400);
  }
}

const FIND_WINDOW_SCRIPT = (title: string, timeoutMs: number): string => `
$ErrorActionPreference='SilentlyContinue'
${WINDOW_HELPERS}
$limit = [DateTime]::Now.AddMilliseconds(${timeoutMs})
while ([DateTime]::Now -lt $limit) {
  if ([XarmanWin]::Find('${title}') -ne [IntPtr]::Zero) { [Console]::Out.Write('FOUND'); exit }
  Start-Sleep -Milliseconds 300
}
[Console]::Out.Write('MISSING')
`;

/** Espera (sin bloquear el servidor) a que exista una ventana visible con ese título. */
function waitForWindow(title: string, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (value: boolean) => {
      if (done) return;
      done = true;
      resolve(value);
    };
    try {
      const child = spawn("powershell", powershellEncodedArgs(FIND_WINDOW_SCRIPT(title, timeoutMs)), {
        stdio: ["ignore", "pipe", "ignore"],
        windowsHide: true,
      });
      let out = "";
      child.stdout?.on("data", (chunk: Buffer) => {
        out += chunk.toString("utf8");
      });
      child.on("close", () => finish(out.includes("FOUND")));
      child.on("error", () => finish(false));
      const guard = setTimeout(() => {
        try {
          child.kill();
        } catch {
          /* ignorar */
        }
        finish(false);
      }, timeoutMs + 10_000);
      guard.unref();
    } catch {
      finish(false);
    }
  });
}

/**
 * Arranque de ventanas: primero la principal (esperando a que aparezca de
 * verdad, con un reintento si Edge perdió el primer lanzamiento) y luego la
 * ventanita mini, para que los dos lanzamientos no compitan entre sí.
 */
async function launchWindows(): Promise<void> {
  openAppWindow();
  let mainOk = await waitForWindow(TITLE_MAIN, 7000);
  if (!mainOk) mainOk = await waitForWindow(TITLE_MAIN, 3000);
  if (!mainOk) {
    openAppWindow();
    mainOk = await waitForWindow(TITLE_MAIN, 8000);
  }
  openMiniWindow();
}

function focusMainWindow(): void {
  try {
    const child = spawn("powershell", powershellEncodedArgs(FOCUS_MAIN_SCRIPT), {
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    });
    let out = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      out += chunk.toString("utf8");
    });
    child.on("close", () => {
      if (!out.includes("FOUND")) openAppWindow();
    });
    child.on("error", () => openAppWindow());
  } catch {
    openAppWindow();
  }
}

// ---------------------------------------------------------------------------
// Estáticos (interfaz React compilada) con token inyectado y CSP estricta
// ---------------------------------------------------------------------------

function serveStatic(req: IncomingMessage, res: ServerResponse, pathname: string): void {
  let rel: string;
  try {
    rel = decodeURIComponent(pathname);
  } catch {
    res.writeHead(400);
    res.end("Bad request");
    return;
  }
  if (rel === "/" || rel === "") rel = "/index.html";

  const safeRel = path.normalize(rel).replace(/^([/\\])+/, "");
  const indexFile = path.join(DIST_DIR, "index.html");
  let filePath = path.resolve(DIST_DIR, safeRel);
  const insideDist =
    filePath === indexFile ||
    filePath.toLowerCase().startsWith(DIST_DIR.toLowerCase() + path.sep);
  if (!insideDist) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }

  let isIndex = filePath === indexFile;
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    if (path.extname(safeRel)) {
      res.writeHead(404);
      res.end("Not found");
      return;
    }
    filePath = indexFile;
    isIndex = true;
  }

  if (isIndex) {
    if (!fs.existsSync(indexFile)) {
      res.writeHead(503, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Falta compilar la interfaz. Ejecuta: npm run build");
      return;
    }
    let html = fs.readFileSync(indexFile, "utf8");
    const inject = `<script nonce="${SESSION_TOKEN}">window.__XARMAN_TOKEN__=${JSON.stringify(SESSION_TOKEN)};</script>`;
    html = html.replace("</head>", `${inject}</head>`);
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "Content-Security-Policy":
        `default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob: data:; ` +
        `style-src 'self' 'unsafe-inline'; script-src 'self' 'nonce-${SESSION_TOKEN}'; ` +
        `connect-src 'self'; frame-ancestors 'none'; base-uri 'none'`,
    });
    res.end(req.method === "HEAD" ? undefined : html);
    return;
  }

  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, {
    "Content-Type": MIME[ext] ?? "application/octet-stream",
    "Cache-Control": "public, max-age=3600",
    "X-Content-Type-Options": "nosniff",
  });
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  fs.createReadStream(filePath).pipe(res);
}

// ---------------------------------------------------------------------------
// API local
// ---------------------------------------------------------------------------

async function handleApi(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  method: string,
): Promise<void> {
  const pathname = url.pathname;

  if (pathname === "/api/events" && method === "GET") {
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    res.write(": connected\n\n");
    everConnected = true;
    cancelShutdownTimer();
    addSseClient(res);
    const clientRole = url.searchParams.get("client");
    if (clientRole === "main") mainSseCount++;
    const ping = setInterval(() => {
      try {
        res.write(": ping\n\n");
      } catch {
        /* el cliente se cerró */
      }
    }, 25_000);
    req.on("close", () => {
      clearInterval(ping);
      removeSseClient(res);
      if (clientRole === "main") mainSseCount = Math.max(0, mainSseCount - 1);
      if (sseClientCount() === 0) scheduleIdleShutdown();
    });
    return;
  }

  if (pathname === "/api/live-status" && method === "GET") {
    sendJson(res, 200, { mainConnected: mainSseCount > 0 });
    return;
  }

  if (pathname === "/api/settings" && method === "GET") {
    sendJson(res, 200, {
      settings: store.settings,
      secrets: store.secrets.status(),
      providers: providerPresets(),
      app_version: APP_VERSION,
    });
    return;
  }

  if (pathname === "/api/settings" && method === "POST") {
    const body = await readJson<Partial<AppSettings>>(req);
    store.settings = normalizeSettings(body);
    store.saveSettings();
    sendJson(res, 200, store.settings);
    return;
  }

  if (pathname === "/api/secret-status" && method === "GET") {
    sendJson(res, 200, store.secrets.status());
    return;
  }

  if (pathname === "/api/secret" && method === "POST") {
    const body = await readJson<{ provider?: string; value?: string }>(req);
    const key = keyNameFor(String(body.provider ?? ""));
    if (!key) throw new HttpError(400, "Proveedor desconocido.");
    const value = String(body.value ?? "").trim();
    if (value.length < 8) throw new HttpError(400, "La API key parece demasiado corta.");
    if (value.length > 512) throw new HttpError(400, "La API key es demasiado larga.");
    if (key === "openai_api_key" && value.startsWith("oc_sk_")) {
      throw new HttpError(
        400,
        "Esa clave es de OpenCode (empieza por oc_sk_...). Pégala en la fila OpenCode Zen, no en OpenAI.",
      );
    }
    store.secrets.set(key, value);
    sendJson(res, 200, { ok: true });
    return;
  }

  if (pathname.startsWith("/api/secret/") && method === "DELETE") {
    const provider = decodeURIComponent(pathname.slice("/api/secret/".length));
    const key = keyNameFor(provider);
    if (!key) throw new HttpError(400, "Proveedor desconocido.");
    store.secrets.delete(key);
    sendJson(res, 200, { ok: true });
    return;
  }

  if (pathname === "/api/chat" && method === "POST") {
    const body = await readJson<{ text?: string }>(req);
    const text = String(body.text ?? "").trim();
    if (!text) throw new HttpError(400, "El mensaje está vacío.");
    if (busy) {
      throw new HttpError(409, "Xarman ya está procesando una tarea. Espera a que termine, señor.");
    }
    busy = true;
    try {
      const reply = await sendMessage(store, text);
      sendJson(res, 200, reply);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      sendJson(res, 400, { error: message });
    } finally {
      busy = false;
    }
    return;
  }

  if (pathname === "/api/windows/mini" && method === "POST") {
    openMiniWindow();
    sendJson(res, 200, { ok: true });
    return;
  }

  if (pathname === "/api/windows/show-main" && method === "POST") {
    focusMainWindow();
    sendJson(res, 200, { ok: true });
    return;
  }

  if (pathname === "/api/windows/close-mini" && method === "POST") {
    closeMiniWindow();
    sendJson(res, 200, { ok: true });
    return;
  }

  if (pathname === "/api/gate/classify" && method === "POST") {
    const body = await readJson<{ text?: string }>(req);
    const text = String(body.text ?? "").trim();
    if (!text) {
      sendJson(res, 200, { decision: "no" });
      return;
    }
    try {
      const decision = await classifyAddressing(store, text);
      sendJson(res, 200, { decision });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      sendJson(res, 400, { error: message });
    }
    return;
  }

  if (pathname === "/api/conversation/new" && method === "POST") {
    store.history = [];
    store.saveHistory();
    sendJson(res, 200, { ok: true });
    return;
  }

  if (pathname === "/api/history" && method === "GET") {
    sendJson(res, 200, store.history);
    return;
  }

  if (pathname === "/api/permission" && method === "POST") {
    const body = await readJson<{ id?: string; decision?: string }>(req);
    const decision = String(body.decision ?? "");
    if (!["allow_once", "allow_always", "deny"].includes(decision)) {
      throw new HttpError(400, "Decisión de permiso inválida.");
    }
    const ok = respondPermission(String(body.id ?? ""), decision as PermissionDecision);
    if (!ok) throw new HttpError(404, "La solicitud de permiso expiró o no existe.");
    sendJson(res, 200, { ok: true });
    return;
  }

  if (pathname === "/api/audit" && method === "GET") {
    const limit = Number(url.searchParams.get("limit") ?? 150);
    sendJson(res, 200, store.readAudit(Number.isFinite(limit) ? limit : 150));
    return;
  }

  if (pathname === "/api/memory" && method === "GET") {
    sendJson(res, 200, { facts: store.memory.facts });
    return;
  }

  if (pathname.startsWith("/api/memory/") && method === "DELETE") {
    const parts = pathname.split("/").filter(Boolean);
    if (parts.length < 4) throw new HttpError(400, "Ruta de memoria inválida.");
    const category = decodeURIComponent(parts[2]);
    const key = decodeURIComponent(parts[3]);
    store.removeFact(category, key);
    sendJson(res, 200, { facts: store.memory.facts });
    return;
  }

  if (pathname === "/api/voice/transcribe" && method === "POST") {
    const body = await readJson<{ audioBase64?: string; mime?: string }>(req, 40_000_000);
    try {
      const text = await transcribeAudio(store, String(body.audioBase64 ?? ""), String(body.mime ?? ""));
      sendJson(res, 200, { text });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      sendJson(res, 400, { error: message });
    }
    return;
  }

  if (pathname === "/api/voice/speech" && method === "POST") {
    const body = await readJson<{ text?: string; voice?: string }>(req);
    try {
      const speech = await synthesizeSpeech(
        store,
        String(body.text ?? ""),
        typeof body.voice === "string" ? body.voice : undefined,
      );
      sendJson(res, 200, speech);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      sendJson(res, 400, { error: message });
    }
    return;
  }

  sendJson(res, 404, { error: "Ruta no encontrada." });
}

// ---------------------------------------------------------------------------
// Servidor
// ---------------------------------------------------------------------------

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? "/", `http://${HOST}:${PORT}`);
    const pathname = url.pathname;
    const method = req.method ?? "GET";

    if (pathname === "/api/health") {
      sendJson(res, 200, { ok: true, app: "xarman", version: APP_VERSION });
      return;
    }

    if (pathname.startsWith("/api/")) {
      if (!isAuthorized(req, url)) {
        sendJson(res, 401, { error: "No autorizado." });
        return;
      }
      await handleApi(req, res, url, method);
      return;
    }

    if (method !== "GET" && method !== "HEAD") {
      sendJson(res, 405, { error: "Método no permitido." });
      return;
    }
    serveStatic(req, res, pathname);
  } catch (error) {
    const status = error instanceof HttpError ? error.status : 500;
    const message = error instanceof Error ? error.message : "Error interno.";
    if (!res.headersSent) {
      sendJson(res, status, { error: message });
    } else {
      try {
        res.end();
      } catch {
        /* ignorar */
      }
    }
  }
});

server.on("error", async (error: NodeJS.ErrnoException) => {
  if (error.code === "EADDRINUSE") {
    try {
      const response = await fetch(`http://${HOST}:${PORT}/api/health`);
      const data = (await response.json()) as { app?: string };
      if (data?.app === "xarman") {
        console.log("[Xarman] Ya hay una instancia en ejecución. Abriendo ventana...");
        if (!NO_OPEN) openAppWindow();
        process.exit(0);
      }
    } catch {
      /* puerto ocupado por otra app */
    }
    console.error(`[Xarman] El puerto ${PORT} está ocupado por otra aplicación.`);
    process.exit(1);
  }
  console.error("[Xarman] Error del servidor:", error);
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  console.log(`[Xarman] Servidor local listo en http://${HOST}:${PORT}`);
  warmupLocalWhisper(store.settings.local_stt_model || "base");
  warmupLocalTts(store);
  if (!NO_OPEN) {
    // Principal + ventanita mini siempre encima; launchWindows evita que los
    // dos lanzamientos de Edge compitan y deja la mini abierta al final.
    void launchWindows();
    // Red de seguridad: si alguna ventana no llegó a abrir, se reintenta.
    const safety = setTimeout(() => {
      void (async () => {
        const mainOk = await waitForWindow(TITLE_MAIN, 1200);
        if (!mainOk) openAppWindow();
        const miniOk = await waitForWindow(TITLE_MINI, 1200);
        if (!miniOk) openMiniWindow();
      })();
    }, 22_000);
    safety.unref();
    // Si la ventana nunca llega a conectarse (p. ej. Edge no abrió), no dejamos el proceso colgado.
    const neverConnected = setTimeout(() => {
      if (!everConnected) {
        console.log("[Xarman] No se abrió ninguna ventana; cerrando el núcleo local.");
        shutdown();
      }
    }, 180_000);
    neverConnected.unref();
  }
});

function shutdown(): void {
  cancelShutdownTimer();
  closeAllEvents();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
