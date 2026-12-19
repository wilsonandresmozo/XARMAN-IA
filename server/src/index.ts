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

function openAppWindow(): void {
  const url = `http://${HOST}:${PORT}/`;
  const candidates = [
    path.join(process.env["ProgramFiles(x86)"] ?? "", "Microsoft", "Edge", "Application", "msedge.exe"),
    path.join(process.env.ProgramFiles ?? "", "Microsoft", "Edge", "Application", "msedge.exe"),
    path.join(process.env.LOCALAPPDATA ?? "", "Microsoft", "Edge", "Application", "msedge.exe"),
  ];
  const edge = candidates.find((candidate) => candidate && fs.existsSync(candidate));
  if (edge) {
    const child = spawn(
      edge,
      [
        `--app=${url}`,
        "--window-size=1360,800",
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-sync",
        "--disable-features=msEdgeFirstRunExperience,msEdgeIdentityFRE",
      ],
      { detached: true, stdio: "ignore" },
    );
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
      if (sseClientCount() === 0) scheduleIdleShutdown();
    });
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
    openAppWindow();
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
