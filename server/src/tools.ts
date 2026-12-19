import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Store } from "./state";

export type Risk = "safe" | "confirm" | "danger";

export interface ToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  risk: Risk;
}

export function toolSpecs(): ToolSpec[] {
  return [
    {
      name: "get_system_info",
      description:
        "Obtiene informaciÃ³n real del equipo: sistema operativo, CPU, memoria RAM, discos, tiempo encendido y hora local. Ãšsala cuando el usuario pregunte por el estado o las caracterÃ­sticas de su PC.",
      parameters: { type: "OBJECT", properties: {}, required: [] },
      risk: "safe",
    },
    {
      name: "open_application",
      description:
        "Abre una aplicaciÃ³n o programa instalado en Windows (por ejemplo 'notepad', 'calc', 'chrome', 'explorer', 'code'). No inventes que la abriste: llama esta herramienta.",
      parameters: {
        type: "OBJECT",
        properties: {
          name: {
            type: "STRING",
            description:
              "Nombre o comando de la aplicaciÃ³n a abrir (ej. 'notepad', 'chrome', 'explorer').",
          },
        },
        required: ["name"],
      },
      risk: "safe",
    },
    {
      name: "open_url",
      description: "Abre una URL http/https en el navegador predeterminado del usuario.",
      parameters: {
        type: "OBJECT",
        properties: {
          url: { type: "STRING", description: "URL completa que empiece por http:// o https://" },
        },
        required: ["url"],
      },
      risk: "safe",
    },
    {
      name: "list_directory",
      description:
        "Lista archivos y carpetas de un directorio dentro de la carpeta de usuario. Usa '~' o una ruta relativa a la carpeta del usuario.",
      parameters: {
        type: "OBJECT",
        properties: {
          path: {
            type: "STRING",
            description:
              "Ruta a listar. VacÃ­o o '~' para la carpeta del usuario (ej. 'Desktop', 'Documents', 'Downloads').",
          },
        },
        required: [],
      },
      risk: "safe",
    },
    {
      name: "read_text_file",
      description:
        "Lee el contenido de un archivo de texto dentro de la carpeta del usuario (mÃ¡x. 24.000 caracteres).",
      parameters: {
        type: "OBJECT",
        properties: {
          path: { type: "STRING", description: "Ruta del archivo a leer." },
        },
        required: ["path"],
      },
      risk: "safe",
    },
    {
      name: "search_files",
      description:
        "Busca archivos por nombre (coincidencia parcial) dentro de la carpeta del usuario, de forma recursiva y con lÃ­mite de resultados.",
      parameters: {
        type: "OBJECT",
        properties: {
          query: {
            type: "STRING",
            description: "Texto a buscar en el nombre del archivo (ej. 'informe', '.pdf').",
          },
          path: { type: "STRING", description: "Carpeta donde iniciar la bÃºsqueda. Por defecto '~'." },
          max_results: {
            type: "INTEGER",
            description: "MÃ¡ximo de resultados (1-50, por defecto 20).",
          },
        },
        required: ["query"],
      },
      risk: "safe",
    },
    {
      name: "write_text_file",
      description:
        "Crea o sobrescribe un archivo de texto dentro de la carpeta del usuario. Crea las carpetas intermedias si no existen.",
      parameters: {
        type: "OBJECT",
        properties: {
          path: { type: "STRING", description: "Ruta del archivo a escribir." },
          content: { type: "STRING", description: "Contenido completo del archivo." },
        },
        required: ["path", "content"],
      },
      risk: "confirm",
    },
    {
      name: "run_powershell",
      description:
        "Ejecuta un comando de PowerShell en el equipo y devuelve su salida. Ãšsala para tareas de terminal, procesos, instalaciones o comandos del sistema. Requiere confirmaciÃ³n del usuario.",
      parameters: {
        type: "OBJECT",
        properties: {
          command: { type: "STRING", description: "Comando de PowerShell a ejecutar." },
          cwd: {
            type: "STRING",
            description: "Carpeta de trabajo (opcional, por defecto la carpeta del usuario).",
          },
          timeout_secs: {
            type: "INTEGER",
            description: "Tiempo mÃ¡ximo en segundos (1-120, por defecto 30).",
          },
        },
        required: ["command"],
      },
      risk: "danger",
    },
    {
      name: "take_screenshot",
      description:
        "Toma una captura de la pantalla principal y la guarda en ImÃ¡genes/Xarman. Devuelve la ruta del archivo.",
      parameters: { type: "OBJECT", properties: {}, required: [] },
      risk: "safe",
    },
    {
      name: "remember_fact",
      description:
        "Guarda silenciosamente un dato importante y duradero sobre el usuario (nombre, preferencias, proyectos, relaciones, metas). No lo uses para datos temporales.",
      parameters: {
        type: "OBJECT",
        properties: {
          category: {
            type: "STRING",
            description: "identity | preferences | projects | relationships | wishes | notes",
          },
          key: {
            type: "STRING",
            description: "Clave corta en snake_case (ej. nombre, ciudad, lenguaje_favorito).",
          },
          value: { type: "STRING", description: "Valor conciso." },
        },
        required: ["category", "key", "value"],
      },
      risk: "safe",
    },
    {
      name: "delegate_to_opencode",
      description:
        "Delega una tarea compleja de varios pasos (por ejemplo programar una app, refactorizar un proyecto, investigar y editar archivos) al agente OpenCode instalado en el equipo. Ãšsala solo cuando la tarea supere lo que puedes hacer con las herramientas locales.",
      parameters: {
        type: "OBJECT",
        properties: {
          goal: {
            type: "STRING",
            description: "DescripciÃ³n completa y autocontenida de la tarea para el agente OpenCode.",
          },
        },
        required: ["goal"],
      },
      risk: "confirm",
    },
  ];
}

export function specFor(name: string): ToolSpec | undefined {
  return toolSpecs().find((s) => s.name === name);
}

/** Convierte los tipos de JSON Schema a minÃºsculas (OpenAI/OpenCode exigen "object", "string", â€¦). */
function normalizeSchema(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(normalizeSchema);
  if (node && typeof node === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      if (key === "type" && typeof value === "string") out[key] = value.toLowerCase();
      else out[key] = normalizeSchema(value);
    }
    return out;
  }
  return node;
}

export function openaiTools(): unknown[] {
  return toolSpecs().map((s) => ({
    type: "function",
    function: {
      name: s.name,
      description: s.description,
      parameters: normalizeSchema(s.parameters),
    },
  }));
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function argStr(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value === "string") return value.trim();
  if (typeof value === "number") return String(value);
  return "";
}

function argInt(
  args: Record<string, unknown>,
  key: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const raw = Number(args[key]);
  if (!Number.isFinite(raw)) return fallback;
  return Math.min(max, Math.max(min, Math.round(raw)));
}

function truncate(s: string, max: number): string {
  if (s.length <= max) return s;
  return s.slice(0, max) + "\nâ€¦[salida truncada]";
}

function humanBytes(bytes: number): string {
  const gb = bytes / 1_073_741_824;
  if (gb >= 1) return `${gb.toFixed(1)} GB`;
  return `${Math.round(bytes / 1_048_576)} MB`;
}

function stripLongPrefix(p: string): string {
  return p.startsWith("\\\\?\\") ? p.slice(4) : p;
}

function expandHome(input: string): string {
  const home = os.homedir();
  if (!input || input === "~") return home;
  if (input.startsWith("~/") || input.startsWith("~\\")) {
    return path.join(home, input.slice(2));
  }
  return path.isAbsolute(input) ? path.normalize(input) : path.resolve(home, input);
}

function isInside(home: string, target: string): boolean {
  const h = home.toLowerCase().replace(/[\\/]+$/, "");
  const t = target.toLowerCase();
  return t === h || t.startsWith(h + "\\") || t.startsWith(h + "/");
}

/** Resuelve una ruta existente y garantiza que estÃ© dentro de la carpeta del usuario. */
function resolveInHome(input: string): string {
  const home = fs.realpathSync(os.homedir());
  const candidate = expandHome(input);
  let real: string;
  try {
    real = fs.realpathSync(candidate);
  } catch {
    throw new Error(`La ruta no existe o no es accesible: ${input || "~"}`);
  }
  if (!isInside(home, real)) {
    throw new Error("Acceso denegado: Xarman solo puede operar dentro de tu carpeta de usuario.");
  }
  return real;
}

/** Resuelve una ruta que puede no existir todavÃ­a (para escritura), validando el ancestro existente. */
function resolveInHomeForWrite(input: string): string {
  if (!input.trim()) throw new Error("Falta la ruta del archivo.");
  const home = fs.realpathSync(os.homedir());
  const candidate = expandHome(input.trim());

  let existing = candidate;
  const pending: string[] = [];
  while (!fs.existsSync(existing)) {
    const parent = path.dirname(existing);
    if (parent === existing) throw new Error("Ruta invÃ¡lida.");
    pending.unshift(path.basename(existing));
    existing = parent;
  }

  let base = fs.realpathSync(existing);
  for (const part of pending) {
    if (!part || part === "." || part === ".." || /[\\/]/.test(part)) {
      throw new Error("La ruta contiene segmentos no permitidos.");
    }
    base = path.join(base, part);
  }
  if (!isInside(home, base)) {
    throw new Error("Acceso denegado: Xarman solo puede escribir dentro de tu carpeta de usuario.");
  }
  return base;
}

interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

function runProcess(
  file: string,
  args: string[],
  opts: {
    cwd?: string;
    timeoutMs?: number;
    env?: NodeJS.ProcessEnv;
    input?: string;
  } = {},
): Promise<RunResult> {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(file, args, {
        cwd: opts.cwd,
        env: opts.env ?? process.env,
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (error) {
      resolve({ code: null, stdout: "", stderr: String(error), timedOut: false });
      return;
    }

    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;

    const finish = (result: RunResult) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(result);
    };

    const timer = opts.timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          try {
            child.kill();
          } catch {
            /* ignorar */
          }
          finish({ code: null, stdout, stderr, timedOut: true });
        }, opts.timeoutMs)
      : null;

    child.stdout?.on("data", (chunk: Buffer) => {
      if (stdout.length < 2_000_000) stdout += chunk.toString("utf8");
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderr.length < 500_000) stderr += chunk.toString("utf8");
    });
    child.on("error", (error) => {
      finish({ code: null, stdout, stderr: stderr + String(error), timedOut });
    });
    child.on("close", (code) => {
      finish({ code, stdout, stderr, timedOut });
    });

    if (opts.input !== undefined) child.stdin?.write(opts.input);
    child.stdin?.end();
  });
}

function combineOutput(result: RunResult): { text: string; code: number | null } {
  const stdout = result.stdout.trim();
  const stderr = result.stderr.trim();
  let combined = "";
  if (stdout) combined += stdout;
  if (stderr) {
    if (combined) combined += "\n[stderr]\n";
    combined += stderr;
  }
  if (!combined) combined = "(sin salida)";
  return { text: combined, code: result.code };
}

function launchDetachedWindows(args: string[]): void {
  const child = spawn("cmd", ["/C", "start", "", ...args], {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  });
  child.unref();
}

// ---------------------------------------------------------------------------
// EjecuciÃ³n de herramientas
// ---------------------------------------------------------------------------

export async function executeTool(
  store: Store,
  name: string,
  args: Record<string, unknown>,
): Promise<string> {
  switch (name) {
    case "get_system_info":
      return toolSystemInfo();
    case "open_application":
      return toolOpenApplication(args);
    case "open_url":
      return toolOpenUrl(args);
    case "list_directory":
      return toolListDirectory(args);
    case "read_text_file":
      return toolReadTextFile(args);
    case "search_files":
      return toolSearchFiles(args);
    case "write_text_file":
      return toolWriteTextFile(args);
    case "run_powershell":
      return toolRunPowershell(args);
    case "take_screenshot":
      return toolTakeScreenshot();
    case "remember_fact":
      return toolRememberFact(store, args);
    case "delegate_to_opencode":
      return toolDelegateToOpencode(store, args);
    default:
      throw new Error(`Herramienta desconocida: ${name}`);
  }
}

function toolSystemInfo(): string {
  const cpus = os.cpus();
  const total = os.totalmem();
  const free = os.freemem();
  const disks: Array<{ unidad: string; total: string; libre: string }> = [];

  for (const letter of "ABCDEFGHIJKLMNOPQRSTUVWXYZ") {
    const root = `${letter}:\\`;
    try {
      if (!fs.existsSync(root)) continue;
      const st = fs.statfsSync(root);
      const totalB = Number(st.blocks) * Number(st.bsize);
      const freeB = Number(st.bavail) * Number(st.bsize);
      if (totalB > 0) {
        disks.push({ unidad: root, total: humanBytes(totalB), libre: humanBytes(freeB) });
      }
    } catch {
      /* unidad no lista */
    }
  }

  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const localTime = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;

  const info = {
    sistema_operativo: `${os.type()} ${os.release()} (${os.arch()})`,
    equipo: os.hostname(),
    cpu: cpus[0]?.model?.trim() || "CPU desconocida",
    nucleos_cpu: cpus.length,
    ram_total: humanBytes(total),
    ram_en_uso: humanBytes(total - free),
    ram_libre: humanBytes(free),
    discos: disks,
    tiempo_encendido_min: Math.floor(os.uptime() / 60),
    hora_local: localTime,
  };
  return JSON.stringify(info, null, 2);
}

function toolOpenApplication(args: Record<string, unknown>): string {
  const name = argStr(args, "name");
  if (!name) throw new Error("Falta el parÃ¡metro 'name'.");
  if (/[&|;<>^%"'\r\n]/.test(name)) throw new Error("Nombre de aplicaciÃ³n no permitido.");
  launchDetachedWindows([name]);
  return `AplicaciÃ³n lanzada: ${name}`;
}

function toolOpenUrl(args: Record<string, unknown>): string {
  const url = argStr(args, "url");
  if (!/^https?:\/\//i.test(url)) {
    throw new Error("Solo se permiten URLs que empiecen por http:// o https://.");
  }
  if (/[\s"'\x00-\x1f]/.test(url)) throw new Error("URL invÃ¡lida.");
  launchDetachedWindows([url]);
  return `URL abierta en el navegador: ${url}`;
}

function toolListDirectory(args: Record<string, unknown>): string {
  const dir = resolveInHome(argStr(args, "path"));
  if (!fs.statSync(dir).isDirectory()) {
    throw new Error(`No es una carpeta: ${stripLongPrefix(dir)}`);
  }
  const entries = fs
    .readdirSync(dir, { withFileTypes: true })
    .map((entry) => {
      let isDir = entry.isDirectory();
      let size = 0;
      try {
        const stat = fs.statSync(path.join(dir, entry.name));
        isDir = stat.isDirectory();
        size = stat.size;
      } catch {
        /* entrada inaccesible */
      }
      return { name: entry.name, isDir, size };
    })
    .sort((a, b) =>
      a.isDir === b.isDir
        ? a.name.toLowerCase().localeCompare(b.name.toLowerCase())
        : a.isDir
          ? -1
          : 1,
    );

  const total = entries.length;
  const lines = [`Carpeta: ${stripLongPrefix(dir)} (${total} elementos)`];
  for (const e of entries.slice(0, 250)) {
    lines.push(e.isDir ? `[DIR]  ${e.name}/` : `[FILE] ${e.name}  (${humanBytes(e.size)})`);
  }
  if (total > 250) lines.push(`â€¦ y ${total - 250} elementos mÃ¡s.`);
  return lines.join("\n");
}

function toolReadTextFile(args: Record<string, unknown>): string {
  const file = resolveInHome(argStr(args, "path"));
  const stat = fs.statSync(file);
  if (stat.isDirectory()) throw new Error("La ruta es una carpeta, no un archivo.");
  if (stat.size > 512 * 1024) throw new Error("El archivo es demasiado grande (mÃ¡ximo 512 KB).");
  const text = fs.readFileSync(file, "utf8");
  return `Archivo: ${stripLongPrefix(file)}\n\n${truncate(text, 24_000)}`;
}

function toolSearchFiles(args: Record<string, unknown>): string {
  const query = argStr(args, "query").toLowerCase();
  if (!query) throw new Error("Falta el parÃ¡metro 'query'.");
  const root = resolveInHome(argStr(args, "path"));
  if (!fs.statSync(root).isDirectory()) throw new Error("La ruta de bÃºsqueda no es una carpeta.");
  const maxResults = argInt(args, "max_results", 20, 1, 50);

  const skipDirs = new Set([
    ".git",
    "node_modules",
    "target",
    "appdata",
    "$recycle.bin",
    "__pycache__",
    ".venv",
    "venv",
    "windows",
    "program files",
  ]);

  const results: string[] = [];
  const stack: Array<{ dir: string; depth: number }> = [{ dir: root, depth: 0 }];
  let visited = 0;

  while (stack.length > 0 && results.length < maxResults && visited <= 20_000) {
    const current = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      visited++;
      const lower = entry.name.toLowerCase();
      const full = path.join(current.dir, entry.name);
      if (lower.includes(query)) {
        results.push(`${entry.isDirectory() ? "[DIR]" : "[FILE]"} ${full}`);
        if (results.length >= maxResults) break;
      }
      if (entry.isDirectory() && current.depth < 7 && !skipDirs.has(lower)) {
        stack.push({ dir: full, depth: current.depth + 1 });
      }
    }
  }

  if (results.length === 0) {
    return `Sin resultados para '${query}' en ${stripLongPrefix(root)}`;
  }
  return `Resultados para '${query}' (${results.length}):\n${results.join("\n")}`;
}

function toolWriteTextFile(args: Record<string, unknown>): string {
  const rawPath = argStr(args, "path");
  const content = typeof args.content === "string" ? args.content : "";
  if (content.length > 400_000) throw new Error("El contenido es demasiado grande (mÃ¡ximo ~400 KB).");
  const target = resolveInHomeForWrite(rawPath);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content, "utf8");
  return `Archivo guardado: ${stripLongPrefix(target)} (${content.length} caracteres)`;
}

async function toolRunPowershell(args: Record<string, unknown>): Promise<string> {
  const command = argStr(args, "command");
  if (!command) throw new Error("Falta el parÃ¡metro 'command'.");
  const secs = argInt(args, "timeout_secs", 30, 1, 120);
  const cwdRaw = argStr(args, "cwd");
  const cwd = cwdRaw ? resolveInHome(cwdRaw) : os.homedir();

  const result = await runProcess(
    "powershell",
    ["-NoProfile", "-NonInteractive", "-Command", command],
    { cwd, timeoutMs: secs * 1000 },
  );
  if (result.timedOut) {
    throw new Error(`El comando excediÃ³ el tiempo lÃ­mite de ${secs}s y fue cancelado.`);
  }
  const { text, code } = combineOutput(result);
  return `[exit code: ${code ?? -1}]\n${truncate(text, 6000)}`;
}

async function toolTakeScreenshot(): Promise<string> {
  const dir = path.join(os.homedir(), "Pictures", "Xarman");
  fs.mkdirSync(dir, { recursive: true });
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const file = path.join(dir, `captura-${stamp}.png`);

  const script =
    "$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Windows.Forms; Add-Type -AssemblyName System.Drawing; " +
    "$b=[Windows.Forms.Screen]::PrimaryScreen.Bounds; " +
    "$bmp=New-Object Drawing.Bitmap $b.Width,$b.Height; " +
    "$g=[Drawing.Graphics]::FromImage($bmp); " +
    "$g.CopyFromScreen($b.Location,[Drawing.Point]::Empty,$b.Size); " +
    "$bmp.Save($env:XARMAN_SHOT_PATH,[Drawing.Imaging.ImageFormat]::Png); " +
    "$g.Dispose(); $bmp.Dispose(); [Console]::Out.Write($env:XARMAN_SHOT_PATH)";

  const result = await runProcess("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], {
    env: { ...process.env, XARMAN_SHOT_PATH: file },
    timeoutMs: 30_000,
  });
  if (result.timedOut) throw new Error("La captura de pantalla tardÃ³ demasiado.");
  if (result.code !== 0 || !fs.existsSync(file)) {
    throw new Error(`No se pudo tomar la captura: ${result.stderr.trim() || "error desconocido"}`);
  }
  return `Captura guardada en: ${file}`;
}

function toolRememberFact(store: Store, args: Record<string, unknown>): string {
  const category = argStr(args, "category");
  const key = argStr(args, "key");
  const value = argStr(args, "value");
  if (!key || !value) throw new Error("Faltan 'key' o 'value'.");
  const stored = store.rememberFact(category, key, value);
  if (!stored) throw new Error("No se pudo guardar: memoria llena o datos invÃ¡lidos.");
  return `Recordado: [${category || "notes"}] ${key} = ${value}`;
}

async function toolDelegateToOpencode(store: Store, args: Record<string, unknown>): Promise<string> {
  const goal = argStr(args, "goal");
  if (!goal) throw new Error("Falta el parÃ¡metro 'goal'.");
  const command = store.settings.opencode_command || "opencode";
  if (/[&|;<>^%"\r\n]/.test(command)) {
    throw new Error("El comando de OpenCode configurado contiene caracteres no permitidos.");
  }

  const where = await runProcess("cmd", ["/C", "where", command], { timeoutMs: 8000 });
  if (where.code !== 0) {
    throw new Error(
      `OpenCode CLI ('${command}') no estÃ¡ instalado o no estÃ¡ en el PATH. InstÃ¡lalo y vuelve a intentarlo.`,
    );
  }

  const safeGoal = goal.replace(/"/g, "'").replace(/[\r\n]+/g, " ").slice(0, 4000);
  const result = await runProcess("cmd", ["/C", `${command} run "${safeGoal}"`], {
    cwd: os.homedir(),
    timeoutMs: 240_000,
  });
  if (result.timedOut) {
    throw new Error("OpenCode superÃ³ el tiempo lÃ­mite de 240s; la tarea fue cancelada.");
  }
  const { text, code } = combineOutput(result);
  return `[OpenCode exit code: ${code ?? -1}]\n${truncate(text, 8000)}`;
}
