import { spawn, type ChildProcess } from "node:child_process";
import path from "node:path";

export interface DesktopWindow {
  id: number;
  process: string;
  title: string;
  x: number;
  y: number;
  w: number;
  h: number;
  minimized: boolean;
  maximized: boolean;
  focused: boolean;
}

interface AgentResultBase {
  ok: boolean;
  error?: string;
}

interface ListWindowsResult extends AgentResultBase {
  screen: { w: number; h: number };
  windows: DesktopWindow[];
}

interface ManageWindowResult extends AgentResultBase {
  action: string;
  focused: boolean | null;
  window: DesktopWindow | null;
}

interface InspectElement {
  type: string;
  name: string;
  cx: number;
  cy: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

interface InspectWindowResult extends AgentResultBase {
  window: DesktopWindow;
  total: number;
  returned: number;
  elements: InspectElement[];
}

interface OcrLine {
  text: string;
  x: number;
  y: number;
  w: number;
  h: number;
  cx: number;
  cy: number;
}

interface ReadScreenResult extends AgentResultBase {
  screen: { w: number; h: number };
  language: string;
  lines: OcrLine[];
}

interface MouseResult extends AgentResultBase {
  action: string;
  cursor: { x: number; y: number };
  at: DesktopWindow | null;
}

interface KeyboardResult extends AgentResultBase {
  message: string;
}

const AGENT_SCRIPT = path.resolve(__dirname, "..", "scripts", "desktop-agent.ps1");

function argStr(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  return typeof value === "string" ? value : value === undefined || value === null ? "" : String(value);
}

function argInt(args: Record<string, unknown>, key: string, fallback: number): number {
  const value = args[key];
  if (typeof value === "number" && Number.isFinite(value)) return Math.trunc(value);
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return Math.trunc(parsed);
  }
  return fallback;
}

function oneLine(value: string, max: number): string {
  const flat = value.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

function truncateText(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}\n…[resultado truncado]`;
}

// ---------------------------------------------------------------------------
// Agente de escritorio persistente (PowerShell en modo -Server)
// Compila C# y carga UI Automation/OCR una sola vez; las acciones siguientes
// responden en decenas de milisegundos en lugar de relanzar PowerShell.
// ---------------------------------------------------------------------------

const AGENT_MARKER = "@@XARMAN@@";

interface PendingRequest {
  resolve: (value: AgentResultBase) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

let agentProcess: ChildProcess | null = null;
let agentStdoutBuffer = "";
let agentStderrTail = "";
let nextRequestId = 1;
let requestQueue: Promise<unknown> = Promise.resolve();
const pendingRequests = new Map<number, PendingRequest>();

function rejectAllPending(message: string): void {
  for (const [id, entry] of pendingRequests) {
    clearTimeout(entry.timer);
    pendingRequests.delete(id);
    entry.reject(new Error(message));
  }
}

function stopAgent(reason?: string): void {
  const child = agentProcess;
  agentProcess = null;
  agentStdoutBuffer = "";
  if (child) {
    try {
      child.kill();
    } catch {
      /* ignorar */
    }
  }
  if (reason) rejectAllPending(reason);
}

function handleAgentLine(rawLine: string): void {
  const line = rawLine.replace(/\r$/, "");
  const marker = line.indexOf(AGENT_MARKER);
  if (marker < 0) return;
  let parsed: (AgentResultBase & { id?: number }) | null = null;
  try {
    parsed = JSON.parse(line.slice(marker + AGENT_MARKER.length)) as AgentResultBase & {
      id?: number;
    };
  } catch {
    return;
  }
  if (!parsed || typeof parsed !== "object") return;
  const id = typeof parsed.id === "number" ? parsed.id : undefined;
  if (id === undefined) return;
  const entry = pendingRequests.get(id);
  if (!entry) return;
  pendingRequests.delete(id);
  clearTimeout(entry.timer);
  entry.resolve(parsed);
}

function ensureAgent(): ChildProcess {
  if (agentProcess && agentProcess.exitCode === null && !agentProcess.killed) {
    return agentProcess;
  }
  agentStdoutBuffer = "";
  agentStderrTail = "";
  const child = spawn(
    "powershell",
    [
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      AGENT_SCRIPT,
      "-Server",
    ],
    { stdio: ["pipe", "pipe", "pipe"], windowsHide: true },
  );
  agentProcess = child;
  child.stdout?.on("data", (chunk: Buffer) => {
    if (agentProcess !== child) return;
    agentStdoutBuffer += chunk.toString("utf8");
    let newline = agentStdoutBuffer.indexOf("\n");
    while (newline >= 0) {
      const line = agentStdoutBuffer.slice(0, newline);
      agentStdoutBuffer = agentStdoutBuffer.slice(newline + 1);
      handleAgentLine(line);
      newline = agentStdoutBuffer.indexOf("\n");
    }
    if (agentStdoutBuffer.length > 200_000) agentStdoutBuffer = "";
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    if (agentProcess !== child) return;
    agentStderrTail = (agentStderrTail + chunk.toString("utf8")).slice(-1500);
  });
  child.on("error", (error) => {
    if (agentProcess !== child) return;
    agentProcess = null;
    rejectAllPending(`No se pudo iniciar el agente de escritorio: ${error.message}`);
  });
  child.on("close", (code) => {
    if (agentProcess !== child) return;
    agentProcess = null;
    const detail = agentStderrTail.replace(/<Objs[\s\S]*<\/Objs>/g, "").trim();
    rejectAllPending(
      `El agente de escritorio se cerró inesperadamente${code !== null ? ` (código ${code})` : ""}${detail ? `: ${detail.slice(0, 200)}` : "."}`,
    );
  });
  return child;
}

function sendAgentRequest<T extends AgentResultBase>(
  action: string,
  args: Record<string, unknown>,
  timeoutMs: number,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let child: ChildProcess;
    try {
      child = ensureAgent();
    } catch (error) {
      reject(
        new Error(
          `No se pudo iniciar el agente de escritorio: ${error instanceof Error ? error.message : String(error)}`,
        ),
      );
      return;
    }
    const id = nextRequestId++;
    const entry: PendingRequest = {
      resolve: (value) => {
        const result = value as T;
        if (result.ok === false) {
          reject(new Error(result.error || "El agente de escritorio devolvió un error."));
        } else {
          resolve(result);
        }
      },
      reject,
      timer: setTimeout(() => {
        pendingRequests.delete(id);
        reject(
          new Error(`La operación '${action}' tardó demasiado (${Math.round(timeoutMs / 1000)} s).`),
        );
        // Si el agente no responde, lo reiniciamos para no bloquear las siguientes órdenes.
        stopAgent("El agente de escritorio no respondió a tiempo y fue reiniciado.");
      }, timeoutMs),
    };
    pendingRequests.set(id, entry);
    try {
      if (!child.stdin) throw new Error("Sin entrada estándar para el agente.");
      child.stdin.write(`${JSON.stringify({ id, action, args })}\n`);
    } catch (error) {
      pendingRequests.delete(id);
      clearTimeout(entry.timer);
      reject(
        new Error(
          `No se pudo enviar la orden al agente de escritorio: ${error instanceof Error ? error.message : String(error)}`,
        ),
      );
    }
  });
}

function runAgent<T extends AgentResultBase>(
  action: string,
  args: Record<string, unknown>,
  timeoutMs = 30_000,
): Promise<T> {
  // El agente procesa las peticiones en orden; encadenamos para no mezclar respuestas.
  const task = requestQueue.then(
    () => sendAgentRequest<T>(action, args, timeoutMs),
    () => sendAgentRequest<T>(action, args, timeoutMs),
  );
  requestQueue = task.then(
    () => undefined,
    () => undefined,
  );
  return task;
}

/** Cierra el proceso persistente del agente de escritorio (al apagar el servidor). */
export function disposeDesktopAgent(): void {
  stopAgent();
}

/** Arranca el agente en segundo plano para que la primera orden no espere su inicio. */
export function warmupDesktopAgent(): void {
  void runAgent("list_windows", {}, 15_000).catch(() => {
    /* si falla, se reintentará cuando se use una herramienta de escritorio */
  });
}

function fmtWindow(w: DesktopWindow, index?: number): string {
  const flags = [w.focused ? "EN FOCO" : "sin foco"];
  if (w.minimized) flags.push("minimizada");
  if (w.maximized) flags.push("maximizada");
  const prefix = index !== undefined ? `#${index} ` : "";
  return `${prefix}[id ${w.id}] ${w.process} | "${oneLine(w.title, 110)}" | ${flags.join(", ")} | ${w.x},${w.y} ${w.w}x${w.h}`;
}

function matchSelector(windows: DesktopWindow[], selector: string): DesktopWindow[] {
  const sel = selector.trim();
  if (!sel) return windows;
  if (/^0x[0-9a-f]+$/i.test(sel) || /^\d+$/.test(sel)) {
    const id = /^0x/i.test(sel) ? parseInt(sel, 16) : Number(sel);
    return windows.filter((w) => w.id === id);
  }
  const low = sel.toLowerCase();
  const exact = windows.filter((w) => w.process.toLowerCase() === low);
  if (exact.length > 0) return exact;
  return windows.filter(
    (w) => w.process.toLowerCase().includes(low) || w.title.toLowerCase().includes(low),
  );
}

// ---------------------------------------------------------------------------
// list_open_windows
// ---------------------------------------------------------------------------

export async function listOpenWindowsText(args: Record<string, unknown>): Promise<string> {
  const res = await runAgent<ListWindowsResult>("list_windows", {}, 20_000);
  let wins = res.windows;
  const app = argStr(args, "app").trim().toLowerCase();
  const query = argStr(args, "query").trim().toLowerCase();
  if (app) {
    wins = wins.filter((w) => w.process.toLowerCase() === app || w.process.toLowerCase().includes(app));
  }
  if (query) {
    wins = wins.filter(
      (w) => w.title.toLowerCase().includes(query) || w.process.toLowerCase().includes(query),
    );
  }
  const header = `Pantalla: ${res.screen.w}x${res.screen.h} px (coordenadas físicas). Ventanas visibles (orden Z, arriba→abajo):`;
  if (wins.length === 0) {
    return `${header}\nNo hay ventanas visibles que coincidan.`;
  }
  const lines = wins.slice(0, 40).map((w, i) => fmtWindow(w, i + 1));
  const footer = `Total: ${wins.length}. Para enfocar, cambiar o cerrar usa manage_window (window = id, proceso o parte del título; index si hay varias del mismo proceso).`;
  return truncateText([header, ...lines, footer].join("\n"), 5000);
}

/** Lista estructurada de ventanas visibles (para reutilizar ventanas existentes, etc.). */
export async function listDesktopWindows(): Promise<{
  screen: { w: number; h: number };
  windows: DesktopWindow[];
}> {
  const res = await runAgent<ListWindowsResult>("list_windows", {}, 20_000);
  return { screen: res.screen, windows: res.windows };
}

interface NavigateWindowResult extends AgentResultBase {
  window: DesktopWindow | null;
  url: string;
}

/** Enfoca una ventana y navega su pestaña actual escribiendo la URL en la barra de direcciones. */
export async function navigateWindowToUrl(
  selector: string,
  url: string,
): Promise<DesktopWindow | null> {
  const res = await runAgent<NavigateWindowResult>("navigate_window", { window: selector, url }, 30_000);
  return res.window;
}

// ---------------------------------------------------------------------------
// manage_window
// ---------------------------------------------------------------------------

interface CycleState {
  key: string;
  ids: number[];
  idx: number;
  ts: number;
}

let cycleState: CycleState | null = null;

async function focusWindowById(id: number): Promise<ManageWindowResult> {
  return runAgent<ManageWindowResult>("manage_window", { action: "focus", window: String(id) }, 25_000);
}

async function switchWindow(direction: 1 | -1, selector: string): Promise<string> {
  const list = await runAgent<ListWindowsResult>("list_windows", {}, 20_000);
  const all = list.windows;
  const sel = selector.trim().toLowerCase();
  let candidates: DesktopWindow[];
  if (sel) {
    candidates = matchSelector(all, selector);
    if (candidates.length > 1) {
      const withoutFocused = candidates.filter((w) => !w.focused);
      if (withoutFocused.length > 0) candidates = withoutFocused;
    }
  } else {
    candidates = all.filter((w) => !w.focused);
  }
  if (candidates.length === 0) {
    return sel
      ? `No hay otra ventana de '${selector}' a la cual cambiar.`
      : "No hay otras ventanas visibles a las cuales cambiar.";
  }

  const now = Date.now();
  const freshIds = candidates.map((w) => w.id);
  if (cycleState && cycleState.key === sel && now - cycleState.ts < 25_000) {
    const existing = new Set(all.map((w) => w.id));
    const valid = cycleState.ids.filter((id) => existing.has(id));
    if (valid.length > 0) {
      const prevTarget = valid[cycleState.idx % valid.length];
      const pos = valid.indexOf(prevTarget);
      const idx = (Math.max(0, pos) + direction + valid.length) % valid.length;
      const targetId = valid[idx];
      const target = all.find((w) => w.id === targetId);
      if (target) {
        cycleState = { key: sel, ids: valid, idx, ts: now };
        const focused = await focusWindowById(targetId);
        const extra = sel
          ? ` (ventana ${idx + 1}/${valid.length} de '${selector}')`
          : ` (${idx + 1}/${valid.length})`;
        return `Ventana cambiada${extra}: ${fmtWindow(focused.window ?? target)}`;
      }
    }
  }

  const idx = direction > 0 ? 0 : candidates.length - 1;
  const target = candidates[idx];
  cycleState = { key: sel, ids: freshIds, idx, ts: now };
  const focused = await focusWindowById(target.id);
  const extra = sel
    ? ` (ventana ${idx + 1}/${candidates.length} de '${selector}')`
    : ` (${idx + 1}/${candidates.length})`;
  return `Ventana cambiada${extra}: ${fmtWindow(focused.window ?? target)}`;
}

export async function manageWindowText(args: Record<string, unknown>): Promise<string> {
  const action = (argStr(args, "action") || "focus").trim().toLowerCase();
  const selector = argStr(args, "window");
  if (action === "switch_next" || action === "switch_previous") {
    return switchWindow(action === "switch_next" ? 1 : -1, selector);
  }
  if (!["focus", "minimize", "maximize", "restore", "close", "move"].includes(action)) {
    throw new Error(
      `Acción de ventana no válida: '${action}'. Usa focus, minimize, maximize, restore, close, move, switch_next o switch_previous.`,
    );
  }
  const payload: Record<string, unknown> = { action, window: selector };
  if (args.index !== undefined) payload.index = argInt(args, "index", 1);
  if (action === "move") {
    payload.x = argInt(args, "x", -99999);
    payload.y = argInt(args, "y", -99999);
    payload.width = argInt(args, "width", 0);
    payload.height = argInt(args, "height", 0);
  }
  const res = await runAgent<ManageWindowResult>("manage_window", payload, 25_000);
  const w = res.window;
  const desc = w ? `${w.process} | "${oneLine(w.title, 100)}" [id ${w.id}]` : "la ventana";
  switch (action) {
    case "focus":
      return res.focused
        ? `Ventana enfocada y en primer plano: ${desc}.`
        : `Se intentó enfocar ${desc}, pero no quedó en primer plano (puede estar bloqueada o en otra pantalla). Prueba de nuevo o usa switch_next.`;
    case "minimize":
      return `Ventana minimizada: ${desc}.`;
    case "maximize":
      return `Ventana maximizada: ${desc}.`;
    case "restore":
      return `Ventana restaurada: ${desc}.`;
    case "close":
      return `Se envió la orden de cerrar la ventana: ${desc}.`;
    case "move":
      return `Ventana movida/redimensionada: ${desc}${w ? ` → ${w.x},${w.y} ${w.w}x${w.h}` : ""}.`;
    default:
      return `Listo: ${desc}.`;
  }
}

// ---------------------------------------------------------------------------
// inspect_window (UI Automation)
// ---------------------------------------------------------------------------

const TYPE_LABELS: Record<string, string> = {
  Button: "botón",
  Hyperlink: "enlace",
  CheckBox: "casilla",
  RadioButton: "opción",
  ComboBox: "desplegable",
  Edit: "campo",
  ListItem: "elemento de lista",
  TabItem: "pestaña",
  MenuItem: "opción de menú",
  TreeItem: "árbol",
  DataItem: "dato",
  Slider: "deslizador",
  Spinner: "selector",
  Text: "texto",
  Image: "imagen",
  Header: "encabezado",
  HeaderItem: "encabezado",
  Pane: "panel",
  Custom: "elemento",
  List: "lista",
  Document: "documento",
};

export async function inspectWindowText(args: Record<string, unknown>): Promise<string> {
  const payload: Record<string, unknown> = {
    window: argStr(args, "window"),
    index: argInt(args, "index", 1),
    query: argStr(args, "query"),
    max: argInt(args, "max", 100),
  };
  const res = await runAgent<InspectWindowResult>("inspect_window", payload, 25_000);
  const w = res.window;
  const header = `Ventana inspeccionada: ${w.process} | "${oneLine(w.title, 110)}" [id ${w.id}] | ${w.x},${w.y} ${w.w}x${w.h}.`;
  if (res.elements.length === 0) {
    return `${header}\nNo se encontraron elementos accesibles por UI Automation${payload.query ? ` con el filtro '${String(payload.query)}'` : ""}. Prueba read_screen (OCR) para leer lo que se ve en pantalla.`;
  }
  const lines = res.elements.map((el, i) => {
    const type = TYPE_LABELS[el.type] ?? el.type.toLowerCase();
    return `[${i + 1}] ${type} "${oneLine(el.name, 110)}" → centro (${el.cx}, ${el.cy}) [${el.w}x${el.h}]`;
  });
  const footer =
    res.total > res.returned
      ? `Mostrando ${res.returned} de ${res.total} elementos. Usa query para filtrar por texto o sube max (hasta 200).`
      : `Total: ${res.total} elementos.`;
  const hint = "Haz clic con mouse_action (action='click', x, y) usando el centro del elemento.";
  return truncateText([header, ...lines, footer, hint].join("\n"), 7500);
}

// ---------------------------------------------------------------------------
// read_screen (OCR de Windows)
// ---------------------------------------------------------------------------

export async function readScreenText(args: Record<string, unknown>): Promise<string> {
  const res = await runAgent<ReadScreenResult>("read_screen", {}, 30_000);
  const query = argStr(args, "query").trim().toLowerCase();
  let lines = res.lines;
  if (query) lines = lines.filter((l) => l.text.toLowerCase().includes(query));
  const header = `Pantalla ${res.screen.w}x${res.screen.h} px. Texto detectado por OCR (${res.language}); cada línea indica el centro (x,y) en píxeles físicos:`;
  if (lines.length === 0) {
    return `${header}\nNo se detectó texto${query ? ` que contenga '${String(args.query)}'` : ""}.`;
  }
  const max = 140;
  const shown = lines.slice(0, max).map((l) => `(${l.cx}, ${l.cy}) ${oneLine(l.text, 170)}`);
  const footer =
    lines.length > max
      ? `Mostrando ${max} de ${lines.length} líneas. Usa query para filtrar por texto.`
      : `Total: ${lines.length} líneas.`;
  return truncateText([header, ...shown, footer].join("\n"), 7500);
}

// ---------------------------------------------------------------------------
// mouse_action
// ---------------------------------------------------------------------------

const MOUSE_ACTIONS = new Set([
  "click",
  "double_click",
  "right_click",
  "middle_click",
  "move",
  "scroll",
  "drag",
]);

export async function mouseActionText(args: Record<string, unknown>): Promise<string> {
  const action = (argStr(args, "action") || "click").trim().toLowerCase();
  if (!MOUSE_ACTIONS.has(action)) {
    throw new Error(`Acción de ratón no válida: '${action}'.`);
  }
  const payload: Record<string, unknown> = { action };
  for (const key of ["x", "y", "amount", "to_x", "to_y", "duration_ms"] as const) {
    if (args[key] !== undefined) payload[key] = argInt(args, key, 0);
  }
  const button = argStr(args, "button").trim().toLowerCase();
  if (button) payload.button = button;

  const res = await runAgent<MouseResult>("mouse", payload, 20_000);
  const at = res.at
    ? ` Ventana bajo el cursor: [id ${res.at.id}] ${res.at.process} | "${oneLine(res.at.title, 90)}".`
    : "";
  switch (action) {
    case "move":
      return `Ratón movido a (${res.cursor.x}, ${res.cursor.y}).${at}`;
    case "scroll":
      return `Rueda del ratón: ${argInt(args, "amount", 3) > 0 ? "hacia arriba" : "hacia abajo"} (${Math.abs(argInt(args, "amount", 3))} muescas).${at}`;
    case "drag":
      return `Arrastre realizado de (${argInt(args, "x", 0)}, ${argInt(args, "y", 0)}) a (${argInt(args, "to_x", 0)}, ${argInt(args, "to_y", 0)}).${at}`;
    case "double_click":
      return `Doble clic en (${res.cursor.x}, ${res.cursor.y}).${at}`;
    case "right_click":
      return `Clic derecho en (${res.cursor.x}, ${res.cursor.y}).${at}`;
    case "middle_click":
      return `Clic central en (${res.cursor.x}, ${res.cursor.y}).${at}`;
    default: {
      const btn = button === "right" ? "derecho" : button === "middle" ? "central" : "izquierdo";
      return `Clic ${btn} en (${res.cursor.x}, ${res.cursor.y}).${at}`;
    }
  }
}

// ---------------------------------------------------------------------------
// keyboard_action
// ---------------------------------------------------------------------------

export async function keyboardActionText(args: Record<string, unknown>): Promise<string> {
  const action = argStr(args, "action").trim().toLowerCase();
  const payload: Record<string, unknown> = {
    action,
    text: argStr(args, "text"),
    keys: argStr(args, "keys"),
  };
  const res = await runAgent<KeyboardResult>("keyboard", payload, 30_000);
  return res.message;
}

// ---------------------------------------------------------------------------
// media: teclas multimedia globales (música en YouTube, Spotify, etc.)
// ---------------------------------------------------------------------------

interface MediaResult extends AgentResultBase {
  media: string;
  message: string;
}

const MEDIA_ACTIONS: Record<string, string> = {
  play_pause: "play_pause",
  pause: "play_pause",
  resume: "play_pause",
  next: "next",
  next_track: "next",
  previous: "previous",
  prev: "previous",
  stop: "stop",
  mute: "mute",
  volume_up: "volume_up",
  volume_down: "volume_down",
};

/** Envía una tecla multimedia del sistema (siguiente, pausa, volumen…). */
export async function mediaAction(action: string): Promise<{ ok: boolean; message: string }> {
  const act = MEDIA_ACTIONS[String(action ?? "").trim().toLowerCase()];
  if (!act) throw new Error(`Acción multimedia no válida: '${action}'.`);
  const res = await runAgent<MediaResult>("media", { action: act }, 10_000);
  return { ok: true, message: res.message || "Tecla multimedia enviada." };
}

export function resetCycleState(): void {
  cycleState = null;
}
