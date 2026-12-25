import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import path from "node:path";
import { cancelCurrentRun, sendMessage } from "./agent";
import { disposeDesktopAgent, warmupDesktopAgent } from "./desktop";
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
  allowFirewallRule,
  firewallRuleExists,
  getRemoteInfo,
  revokeRemoteDevice,
  rotatePairCode,
  stopRemoteServers,
  syncRemote,
  type RemoteHost,
} from "./remote";
import { bassBoostStatus, setBassBoost, toggleBassBoost } from "./audioFx";
import { disposeGuardian, syncGuardian, triggerGuardianAlarm } from "./guardian";
import { registerRestartHandler } from "./lifecycle";
import { stopPcSpeech } from "./pcSpeech";
import { xarmanProjectRoot } from "./project";
import {
  deleteVoiceprint,
  enrollSpeaker,
  ensureSpeakerModel,
  localSpeaker,
  speakerStatus,
  verifySpeaker,
  warmupSpeaker,
} from "./speaker";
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

// Orbe flotante (ventana WPF transparente) y último estado en vivo de la ventana principal.
let orbProcess: ChildProcess | null = null;

interface OrbLiveState {
  activity: string;
  awaitingCommand: boolean;
  pendingConfirm: boolean;
  followupActive: boolean;
  handsFree: boolean;
  recording: boolean;
  wakeWord: string;
  updatedAt: number;
}

let orbLiveState: OrbLiveState = {
  activity: "idle",
  awaitingCommand: false,
  pendingConfirm: false,
  followupActive: false,
  handsFree: true,
  recording: false,
  wakeWord: "Xarman",
  updatedAt: 0,
};

function orbRunning(): boolean {
  return orbProcess !== null && orbProcess.exitCode === null && !orbProcess.killed;
}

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

const remoteHost: RemoteHost = {
  appVersion: APP_VERSION,
  isBusy: () => busy,
  runExclusive: async (text: string) => {
    if (busy) throw new Error("XARMAN ya está procesando una tarea, señor. Espera o pulsa Detener.");
    busy = true;
    try {
      return await sendMessage(store, text, {
        fromRemote: true,
        quiet: store.settings.remote_quiet !== false,
      });
    } finally {
      busy = false;
    }
  },
  getLiveState: () => orbLiveState,
  cancelShutdownTimer,
  scheduleIdleShutdown,
};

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

/** Pasa scripts largos de PowerShell codificados en UTF-16LE/base64 (evita problemas de comillas). */
function powershellEncodedArgs(script: string): string[] {
  return [
    "-NoProfile",
    "-NonInteractive",
    "-EncodedCommand",
    Buffer.from(script, "utf16le").toString("base64"),
  ];
}

/** Ruta del orbe flotante 3D (ventana WPF transparente, sin bordes ni barra de título). */
function miniOrbScriptPath(): string {
  return path.resolve(__dirname, "..", "scripts", "mini-orb.ps1");
}

/** Abre (o reutiliza) el orbe flotante 3D siempre encima: solo se ve la esfera animada. */
function openMiniWindow(): void {
  if (orbRunning()) return;
  const script = miniOrbScriptPath();
  if (!fs.existsSync(script)) {
    console.error("[Xarman] No se encontró scripts/mini-orb.ps1; no se abrirá el orbe.");
    return;
  }
  try {
    const child = spawn(
      "powershell",
      [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-STA",
        "-WindowStyle",
        "Hidden",
        "-File",
        script,
      ],
      {
        env: {
          ...process.env,
          XARMAN_ORB_URL: `http://${HOST}:${PORT}`,
          XARMAN_ORB_TOKEN: SESSION_TOKEN,
        },
        stdio: "ignore",
        windowsHide: true,
      },
    );
    orbProcess = child;
    child.on("exit", () => {
      if (orbProcess === child) orbProcess = null;
      if (sseClientCount() === 0) scheduleIdleShutdown();
    });
    child.on("error", () => {
      if (orbProcess === child) orbProcess = null;
    });
  } catch {
    orbProcess = null;
  }
}

/** Cierra el orbe flotante (menú «Cerrar orbe» o botón de la API). */
function closeMiniWindow(): void {
  if (!orbRunning()) return;
  try {
    orbProcess?.kill();
  } catch {
    /* ignorar */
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
      speaker: speakerStatus(store),
    });
    return;
  }

  if (pathname === "/api/settings" && method === "POST") {
    const body = await readJson<Partial<AppSettings>>(req);
    const wasSpeakerOn = store.settings.speaker_id_enabled;
    const nextSettings = normalizeSettings(body);
    // El botón de autorización vive en el celular: el guardián necesita el
    // control remoto activo para poder quitar la pantalla roja.
    if (nextSettings.guardian_enabled && !nextSettings.remote_enabled) {
      nextSettings.remote_enabled = true;
    }
    store.settings = nextSettings;
    store.saveSettings();
    if (!wasSpeakerOn && store.settings.speaker_id_enabled) warmupSpeaker(store);
    await syncRemote(store, remoteHost);
    syncGuardian(store);
    sendJson(res, 200, store.settings);
    return;
  }

  if (pathname === "/api/guardian/test" && method === "POST") {
    triggerGuardianAlarm(store, "test", "manual");
    sendJson(res, 200, { ok: true });
    return;
  }

  if (pathname === "/api/remote/info" && method === "GET") {
    sendJson(res, 200, await getRemoteInfo(store));
    return;
  }

  if (pathname === "/api/remote/new-code" && method === "POST") {
    rotatePairCode();
    sendJson(res, 200, await getRemoteInfo(store));
    return;
  }

  if (pathname.startsWith("/api/remote/devices/") && method === "DELETE") {
    const id = decodeURIComponent(pathname.slice("/api/remote/devices/".length));
    if (!revokeRemoteDevice(store, id)) throw new HttpError(404, "Dispositivo no encontrado.");
    sendJson(res, 200, await getRemoteInfo(store));
    return;
  }

  if (pathname === "/api/remote/firewall" && method === "GET") {
    sendJson(res, 200, { allowed: await firewallRuleExists() });
    return;
  }

  if (pathname === "/api/remote/firewall" && method === "POST") {
    sendJson(res, 200, await allowFirewallRule());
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

  if (pathname === "/api/chat/cancel" && method === "POST") {
    const cancelled = cancelCurrentRun();
    sendJson(res, 200, { ok: true, cancelled });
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

  if (pathname === "/api/live-state" && method === "POST") {
    const body = await readJson<Record<string, unknown>>(req);
    const activity = typeof body.activity === "string" ? body.activity : "idle";
    orbLiveState = {
      activity,
      awaitingCommand: Boolean(body.awaitingCommand),
      pendingConfirm: Boolean(body.pendingConfirm),
      followupActive: Boolean(body.followupActive),
      handsFree: body.handsFree !== false,
      recording: Boolean(body.recording),
      wakeWord: typeof body.wakeWord === "string" ? body.wakeWord : "Xarman",
      updatedAt: Date.now(),
    };
    sendJson(res, 200, { ok: true });
    return;
  }

  if (pathname === "/api/orb-state" && method === "GET") {
    const fresh = orbLiveState.updatedAt > 0 && Date.now() - orbLiveState.updatedAt < 8000;
    const flag = (value: boolean): string => (value ? "1" : "0");
    const stateLine = [
      fresh ? orbLiveState.activity : "idle",
      flag(fresh && orbLiveState.awaitingCommand),
      flag(fresh && orbLiveState.pendingConfirm),
      flag(fresh && orbLiveState.followupActive),
      flag(fresh ? orbLiveState.handsFree : true),
      flag(fresh && orbLiveState.recording),
      flag(mainSseCount > 0),
    ].join("|");
    res.writeHead(200, {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });
    res.end(stateLine);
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

  if (pathname === "/api/audio/bass" && method === "GET") {
    sendJson(res, 200, bassBoostStatus(store));
    return;
  }

  if (pathname === "/api/audio/bass" && method === "POST") {
    const body = await readJson<{ enabled?: boolean; toggle?: boolean }>(req);
    try {
      const status =
        typeof body.enabled === "boolean" ? setBassBoost(store, body.enabled) : toggleBassBoost(store);
      sendJson(res, 200, status);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      sendJson(res, 400, { error: message });
    }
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

  if (pathname === "/api/voice/speaker" && method === "GET") {
    sendJson(res, 200, { speaker: speakerStatus(store) });
    return;
  }

  if (pathname === "/api/voice/speaker" && method === "DELETE") {
    sendJson(res, 200, { speaker: deleteVoiceprint(store) });
    return;
  }

  if (pathname === "/api/voice/speaker/enroll" && method === "POST") {
    const body = await readJson<{ samples?: string[] }>(req, 24_000_000);
    try {
      const speaker = await enrollSpeaker(
        store,
        Array.isArray(body.samples) ? body.samples.map((s) => String(s)) : [],
      );
      sendJson(res, 200, { speaker });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      sendJson(res, 400, { error: message });
    }
    return;
  }

  if (pathname === "/api/voice/speaker/verify" && method === "POST") {
    const body = await readJson<{ audioBase64?: string }>(req, 24_000_000);
    try {
      const check = await verifySpeaker(store, String(body.audioBase64 ?? ""));
      sendJson(res, 200, check);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      sendJson(res, 400, { error: message });
    }
    return;
  }

  if (pathname === "/api/voice/speaker/model" && method === "POST") {
    try {
      await ensureSpeakerModel();
      sendJson(res, 200, { speaker: speakerStatus(store) });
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
  warmupSpeaker(store);
  // Deja listo el agente de escritorio persistente (ventanas, UIA, OCR, ratón/teclado).
  warmupDesktopAgent();
  // Control remoto desde el celular (solo si está activado en Ajustes).
  void syncRemote(store, remoteHost).catch((error) => {
    console.error("[Xarman] Control remoto:", error);
  });
  // Modo guardián anti-tamper (si está activado en Ajustes).
  syncGuardian(store);
  if (!NO_OPEN) {
    // Principal + ventanita mini siempre encima; launchWindows evita que los
    // dos lanzamientos de Edge compitan y deja la mini abierta al final.
    void launchWindows();
    // Red de seguridad: si la ventana principal o el orbe no llegaron a abrir, se reintenta.
    const safety = setTimeout(() => {
      void (async () => {
        const mainOk = await waitForWindow(TITLE_MAIN, 1200);
        if (!mainOk) openAppWindow();
        if (!orbRunning()) openMiniWindow();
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

function shutdown(restart = false): void {
  cancelShutdownTimer();
  if (restartTimer) {
    clearTimeout(restartTimer);
    restartTimer = null;
  }
  void stopRemoteServers();
  try {
    stopPcSpeech();
  } catch {
    /* ignorar */
  }
  try {
    disposeGuardian();
  } catch {
    /* ignorar */
  }
  try {
    localSpeaker.dispose();
  } catch {
    /* ignorar */
  }
  try {
    disposeDesktopAgent();
  } catch {
    /* ignorar */
  }
  try {
    if (orbRunning()) orbProcess?.kill();
  } catch {
    /* ignorar */
  }
  closeAllEvents();
  if (restart) {
    try {
      const root = xarmanProjectRoot();
      const entry = path.join(root, "server-dist", "index.cjs");
      const helper = path.join(root, "scripts", "restart-xarman.ps1");
      if (fs.existsSync(entry) && fs.existsSync(helper)) {
        const args = [
          "-NoProfile",
          "-NonInteractive",
          "-ExecutionPolicy",
          "Bypass",
          "-File",
          helper,
          "-NodePath",
          process.execPath,
          "-Entry",
          entry,
          "-Root",
          root,
          "-WaitMs",
          "800",
        ];
        if (NO_OPEN) args.push("-NoWindowClose");
        const launcher = spawn("powershell", args, {
          cwd: root,
          detached: true,
          stdio: "ignore",
          windowsHide: true,
        });
        launcher.unref();
      }
    } catch {
      /* si falla el lanzador, al menos se cierra la instancia actual */
    }
  }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}

let restartTimer: NodeJS.Timeout | null = null;
registerRestartHandler((delayMs) => {
  if (restartTimer) clearTimeout(restartTimer);
  restartTimer = setTimeout(() => {
    restartTimer = null;
    shutdown(true);
  }, delayMs);
  restartTimer.unref?.();
});

process.on("SIGINT", () => shutdown());
process.on("SIGTERM", () => shutdown());
