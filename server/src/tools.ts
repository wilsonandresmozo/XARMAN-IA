import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  inspectWindowText,
  keyboardActionText,
  listDesktopWindows,
  listOpenWindowsText,
  manageWindowText,
  mouseActionText,
  navigateWindowToUrl,
  readScreenText,
  type DesktopWindow,
} from "./desktop";
import { setBassBoost, toggleBassBoost } from "./audioFx";
import { scheduleXarmanRestart } from "./lifecycle";
import { isXarmanProject, xarmanProjectRoot } from "./project";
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
        "Obtiene información real del equipo: sistema operativo, CPU, memoria RAM, discos, tiempo encendido y hora local. Úsala cuando el usuario pregunte por el estado o las características de su PC.",
      parameters: { type: "OBJECT", properties: {}, required: [] },
      risk: "safe",
    },
    {
      name: "open_application",
      description:
        "Abre una aplicación instalada en Windows (por ejemplo 'OpenCode', 'notepad', 'calc', 'chrome', 'edge', 'brave', 'code', 'spotify', 'whatsapp'). Resuelve accesos directos del menú Inicio y rutas conocidas. No inventes que la abriste: llama esta herramienta y comprueba el resultado.",
      parameters: {
        type: "OBJECT",
        properties: {
          name: {
            type: "STRING",
            description:
              "Nombre de la aplicación a abrir (ej. 'opencode', 'notepad', 'chrome', 'brave', 'code').",
          },
        },
        required: ["name"],
      },
      risk: "safe",
    },
    {
      name: "list_open_windows",
      description:
        "Lista las ventanas visibles del escritorio con su id, proceso, título, estado (foco, minimizada, maximizada) y posición. Si hay varias ventanas del mismo navegador (por ejemplo varias de Brave) aparecen todas por separado. Úsala antes de cambiar de ventana, inspeccionar, hacer clic o cerrar algo.",
      parameters: {
        type: "OBJECT",
        properties: {
          app: {
            type: "STRING",
            description: "Filtro opcional por proceso (ej. 'brave', 'steam').",
          },
          query: {
            type: "STRING",
            description: "Filtro opcional por texto en el título o proceso.",
          },
        },
        required: [],
      },
      risk: "safe",
    },
    {
      name: "manage_window",
      description:
        "Controla ventanas abiertas. Acciones: 'focus' (traer al frente y restaurar si está minimizada), 'minimize', 'maximize', 'restore', 'close' (cierra la ventana sin matar el proceso completo), 'move' (con x, y, width, height) o 'switch_next'/'switch_previous' (cambiar a la siguiente/anterior ventana; opcionalmente limitado a un proceso en 'window'). Para elegir una ventana usa 'window' con el id de list_open_windows, el nombre del proceso (ej. 'brave', 'steam') o parte del título; si hay varias del mismo proceso usa 'index' (1 = la más reciente).",
      parameters: {
        type: "OBJECT",
        properties: {
          action: {
            type: "STRING",
            description:
              "focus | minimize | maximize | restore | close | move | switch_next | switch_previous",
          },
          window: {
            type: "STRING",
            description:
              "Id de la ventana, proceso ('brave', 'steam') o parte del título. Opcional en switch_next/switch_previous.",
          },
          index: {
            type: "INTEGER",
            description:
              "Si hay varias ventanas que coinciden, cuál elegir (1 = la primera en orden Z; por defecto 1).",
          },
          x: { type: "INTEGER", description: "Solo para move: posición X en píxeles físicos." },
          y: { type: "INTEGER", description: "Solo para move: posición Y en píxeles físicos." },
          width: { type: "INTEGER", description: "Solo para move: ancho en píxeles." },
          height: { type: "INTEGER", description: "Solo para move: alto en píxeles." },
        },
        required: ["action"],
      },
      risk: "confirm",
    },
    {
      name: "inspect_window",
      description:
        "Lee la interfaz de una ventana con UI Automation: devuelve los elementos visibles (botones, enlaces, pestañas, elementos de lista, textos, campos…) con su nombre y coordenadas del centro en pantalla. Úsala para saber qué hay en una ventana antes de hacer clic (por ejemplo la lista de videos de YouTube en Brave, la biblioteca de Steam o los botones de una app). Si hay demasiados elementos, usa 'query' para filtrar por texto. Si la ventana está minimizada, primero enfócala con manage_window.",
      parameters: {
        type: "OBJECT",
        properties: {
          window: {
            type: "STRING",
            description:
              "Id, proceso o parte del título de la ventana. Si se omite, usa la ventana en primer plano.",
          },
          index: {
            type: "INTEGER",
            description: "Si hay varias ventanas que coinciden, cuál inspeccionar (por defecto 1).",
          },
          query: {
            type: "STRING",
            description: "Filtro opcional: solo elementos cuyo nombre contenga este texto.",
          },
          max: {
            type: "INTEGER",
            description: "Máximo de elementos a devolver (5-200, por defecto 100).",
          },
        },
        required: [],
      },
      risk: "safe",
    },
    {
      name: "read_screen",
      description:
        "Lee con OCR (reconocimiento de texto de Windows) todo lo que se ve en la pantalla y devuelve cada línea de texto con sus coordenadas de centro en píxeles físicos. Úsala cuando inspect_window no muestre contenido (juegos, Steam, reproductores, imágenes), para localizar algo visible por su texto o para verificar el resultado de una acción. No necesitas tomar captura antes.",
      parameters: {
        type: "OBJECT",
        properties: {
          query: {
            type: "STRING",
            description: "Filtro opcional: solo líneas que contengan este texto.",
          },
        },
        required: [],
      },
      risk: "safe",
    },
    {
      name: "mouse_action",
      description:
        "Controla el ratón en la pantalla. Coordenadas en píxeles físicos (las mismas que devuelven inspect_window, read_screen y list_open_windows). Acciones: 'click', 'double_click', 'right_click', 'middle_click', 'move', 'scroll' (amount positivo = arriba, negativo = abajo) y 'drag' (de x,y a to_x,to_y). Antes de hacer clic, enfoca la ventana con manage_window y localiza el objetivo con inspect_window o read_screen; luego haz clic en el centro indicado. Devuelve la ventana que quedó bajo el cursor.",
      parameters: {
        type: "OBJECT",
        properties: {
          action: {
            type: "STRING",
            description:
              "click | double_click | right_click | middle_click | move | scroll | drag",
          },
          x: { type: "INTEGER", description: "Coordenada X en píxeles físicos." },
          y: { type: "INTEGER", description: "Coordenada Y en píxeles físicos." },
          button: {
            type: "STRING",
            description: "Para click: left (por defecto), right o middle.",
          },
          amount: {
            type: "INTEGER",
            description: "Para scroll: número de muescas (positivo arriba, negativo abajo).",
          },
          to_x: { type: "INTEGER", description: "Para drag: X final." },
          to_y: { type: "INTEGER", description: "Para drag: Y final." },
          duration_ms: { type: "INTEGER", description: "Para drag: duración en ms (por defecto 500)." },
        },
        required: ["action"],
      },
      risk: "confirm",
    },
    {
      name: "keyboard_action",
      description:
        "Envía teclado a la ventana en primer plano. action='type' con 'text' escribe texto (admite acentos y ñ); action='press' con 'keys' pulsa una tecla o combinación: enter, tab, esc, space, backspace, delete, up, down, left, right, home, end, pageup, pagedown, f1-f12, ctrl+l, ctrl+t, ctrl+w, ctrl+a, ctrl+c, ctrl+v, ctrl+f, alt+tab, alt+f4, win+d, etc. Úsala para escribir en buscadores o campos, navegar con atajos, pausar/reanudar video (space) o cerrar pestañas.",
      parameters: {
        type: "OBJECT",
        properties: {
          action: {
            type: "STRING",
            description: "type (escribir texto) o press (pulsar teclas/atajo).",
          },
          text: {
            type: "STRING",
            description: "Texto a escribir (solo para action='type').",
          },
          keys: {
            type: "STRING",
            description:
              "Tecla o combinación a pulsar (solo para action='press'), por ejemplo 'enter', 'ctrl+l', 'alt+tab'.",
          },
        },
        required: ["action"],
      },
      risk: "confirm",
    },
    {
      name: "close_application",
      description:
        "Cierra aplicaciones abiertas. Usa name='browser' para cerrar los navegadores (Chrome, Edge, Firefox, Brave, Opera, Vivaldi). Usa un nombre concreto ('opencode', 'notepad', 'spotify', 'discord', 'code', 'whatsapp'…) solo si el usuario pidió cerrar ESA aplicación. IMPORTANTE: si el usuario dice 'cierra X y abre Y' o 'cierra X y ahora Y', cierra únicamente X y luego abre Y con open_application; nunca cierres Y. No cierres Xarman ni OpenCode sin una petición explícita e inequívoca.",
      parameters: {
        type: "OBJECT",
        properties: {
          name: {
            type: "STRING",
            description:
              "'browser' para todos los navegadores, o el nombre de una aplicación concreta a cerrar.",
          },
        },
        required: ["name"],
      },
      risk: "confirm",
    },
    {
      name: "open_url",
      description:
        "Abre una URL http/https en el navegador predeterminado del usuario. Si es una URL de YouTube y ya hay una ventana de YouTube abierta, la reutiliza navegando en esa misma ventana en vez de abrir otra.",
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
      name: "play_music",
      description:
        "Reproduce una canción, artista, álbum o playlist en YouTube: busca el primer resultado y lo reproduce automáticamente. Si ya existe una ventana de YouTube abierta, reproduce la nueva canción EN ESA MISMA ventana (deteniendo la anterior) sin abrir ventanas nuevas. Úsala SIEMPRE para peticiones de música («reproduce…», «pon…», «quiero escuchar…», «cambia la canción por…»). No uses run_powershell ni open_url para buscar canciones.",
      parameters: {
        type: "OBJECT",
        properties: {
          query: {
            type: "STRING",
            description: "Nombre de la canción, artista, álbum o playlist a reproducir (ej. 'Mägo de Oz La costa del silencio').",
          },
        },
        required: ["query"],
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
              "Ruta a listar. Vacío o '~' para la carpeta del usuario (ej. 'Desktop', 'Documents', 'Downloads').",
          },
        },
        required: [],
      },
      risk: "safe",
    },
    {
      name: "read_text_file",
      description:
        "Lee el contenido de un archivo de texto dentro de la carpeta del usuario (máx. 24.000 caracteres).",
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
        "Busca archivos por nombre (coincidencia parcial) dentro de la carpeta del usuario, de forma recursiva y con límite de resultados.",
      parameters: {
        type: "OBJECT",
        properties: {
          query: {
            type: "STRING",
            description: "Texto a buscar en el nombre del archivo (ej. 'informe', '.pdf').",
          },
          path: { type: "STRING", description: "Carpeta donde iniciar la búsqueda. Por defecto '~'." },
          max_results: {
            type: "INTEGER",
            description: "Máximo de resultados (1-50, por defecto 20).",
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
        "Ejecuta un comando de PowerShell en el equipo y devuelve su salida. Úsala para tareas de terminal, procesos, instalaciones o comandos del sistema. Requiere confirmación del usuario.",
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
            description: "Tiempo máximo en segundos (1-120, por defecto 30).",
          },
        },
        required: ["command"],
      },
      risk: "danger",
    },
    {
      name: "take_screenshot",
      description:
        "Toma una captura de la pantalla principal y la guarda en Imágenes/Xarman (devuelve la ruta del archivo). Para leer el texto y las coordenadas de lo que se ve en pantalla usa read_screen.",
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
        "Delega una tarea compleja de varios pasos (por ejemplo programar una app, refactorizar un proyecto, investigar y editar archivos) al agente OpenCode instalado en el equipo. Úsala solo cuando la tarea supere lo que puedes hacer con las herramientas locales.",
      parameters: {
        type: "OBJECT",
        properties: {
          goal: {
            type: "STRING",
            description: "Descripción completa y autocontenida de la tarea para el agente OpenCode.",
          },
        },
        required: ["goal"],
      },
      risk: "confirm",
    },
    {
      name: "self_modify",
      description:
        "Modifica el propio código fuente de XARMAN (interfaz React, servidor Node, scripts, pruebas y documentación) siguiendo una instrucción del usuario. Usa el agente de programación OpenCode CLI dentro de la carpeta del proyecto, aplica los cambios, ejecuta las pruebas y compila. Úsala cuando el usuario pida cambiar, corregir o agregar funciones a XARMAN (apariencia, voces, alarmas, control remoto, herramientas, comportamiento). Puede tardar varios minutos.",
      parameters: {
        type: "OBJECT",
        properties: {
          goal: {
            type: "STRING",
            description:
              "Instrucción completa y autocontenida para modificar XARMAN: qué debe hacer, textos exactos si aplican, ejemplos, restricciones y qué conservar.",
          },
        },
        required: ["goal"],
      },
      risk: "confirm",
    },
    {
      name: "restart_xarman",
      description:
        "Reinicia XARMAN de forma ordenada tras unos segundos para aplicar cambios de código ya compilados (por ejemplo después de self_modify). La ventana actual se cierra y se abre una nueva con la versión actualizada.",
      parameters: {
        type: "OBJECT",
        properties: {
          delay_seconds: {
            type: "NUMBER",
            description: "Segundos antes de reiniciar (por defecto 7; mínimo 2, máximo 30).",
          },
        },
      },
      risk: "confirm",
    },
    {
      name: "set_bass_boost",
      description:
        "Activa, desactiva o alterna el modo bajo (Bass Boost) del PC mediante Equalizer APO. Úsala cuando el usuario pida «modo bajo», «más bajo», «bass boost», «más graves» o «quita el bajo».",
      parameters: {
        type: "OBJECT",
        properties: {
          enabled: {
            type: "BOOLEAN",
            description: "true para activar el modo bajo, false para desactivarlo. Si se omite, alterna el estado actual.",
          },
        },
      },
      risk: "safe",
    },
  ];
}

export function specFor(name: string): ToolSpec | undefined {
  return toolSpecs().find((s) => s.name === name);
}

/** Convierte los tipos de JSON Schema a minúsculas (OpenAI/OpenCode exigen "object", "string", …). */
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
  return s.slice(0, max) + "\n…[salida truncada]";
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

/** Resuelve una ruta existente y garantiza que esté dentro de la carpeta del usuario. */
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

/** Resuelve una ruta que puede no existir todavía (para escritura), validando el ancestro existente. */
function resolveInHomeForWrite(input: string): string {
  if (!input.trim()) throw new Error("Falta la ruta del archivo.");
  const home = fs.realpathSync(os.homedir());
  const candidate = expandHome(input.trim());

  let existing = candidate;
  const pending: string[] = [];
  while (!fs.existsSync(existing)) {
    const parent = path.dirname(existing);
    if (parent === existing) throw new Error("Ruta inválida.");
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
// Resolución de aplicaciones instaladas (para abrirlas de forma fiable)
// ---------------------------------------------------------------------------

interface ResolvedApp {
  kind: "exe" | "lnk" | "command";
  target: string;
  label: string;
}

function normalizeAppName(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/^.*[\\/]/, "")
    .replace(/\.(exe|lnk)$/i, "")
    .replace(/[^a-z0-9+ ._-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const BUILTIN_COMMANDS: Record<string, string> = {
  notepad: "notepad.exe",
  "bloc de notas": "notepad.exe",
  calc: "calc.exe",
  calculadora: "calc.exe",
  mspaint: "mspaint.exe",
  paint: "mspaint.exe",
  explorer: "explorer.exe",
  explorador: "explorer.exe",
  "explorador de archivos": "explorer.exe",
  cmd: "cmd.exe",
  "simbolo del sistema": "cmd.exe",
  powershell: "powershell.exe",
  pwsh: "pwsh.exe",
  wt: "wt.exe",
  terminal: "wt.exe",
  taskmgr: "taskmgr.exe",
  "administrador de tareas": "taskmgr.exe",
  control: "control.exe",
  "panel de control": "control.exe",
  msconfig: "msconfig.exe",
  winver: "winver.exe",
  regedit: "regedit.exe",
};

function appCandidatePaths(norm: string): string[] {
  const local = process.env.LOCALAPPDATA ?? "";
  const roaming = process.env.APPDATA ?? "";
  const pf = process.env.ProgramFiles ?? "C:\\Program Files";
  const pf86 = process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)";

  const opencode = [
    path.join(local, "Programs", "ai.opencode.desktop", "OpenCode.exe"),
    path.join(local, "Programs", "OpenCode", "OpenCode.exe"),
    path.join(local, "Programs", "opencode", "OpenCode.exe"),
  ];
  const edge = [
    path.join(pf86, "Microsoft", "Edge", "Application", "msedge.exe"),
    path.join(pf, "Microsoft", "Edge", "Application", "msedge.exe"),
  ];
  const chrome = [
    path.join(pf, "Google", "Chrome", "Application", "chrome.exe"),
    path.join(pf86, "Google", "Chrome", "Application", "chrome.exe"),
    path.join(local, "Google", "Chrome", "Application", "chrome.exe"),
  ];
  const brave = [
    path.join(local, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
    path.join(pf, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
    path.join(pf86, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
  ];
  const firefox = [
    path.join(pf, "Mozilla Firefox", "firefox.exe"),
    path.join(pf86, "Mozilla Firefox", "firefox.exe"),
  ];
  const vscode = [
    path.join(local, "Programs", "Microsoft VS Code", "Code.exe"),
    path.join(pf, "Microsoft VS Code", "Code.exe"),
  ];

  const map: Record<string, string[]> = {
    opencode,
    "opencode desktop": opencode,
    edge,
    msedge: edge,
    "microsoft edge": edge,
    chrome,
    "google chrome": chrome,
    brave,
    "brave browser": brave,
    firefox,
    "mozilla firefox": firefox,
    opera: [
      path.join(local, "Programs", "Opera", "opera.exe"),
      path.join(pf, "Opera", "opera.exe"),
    ],
    "opera gx": [path.join(local, "Programs", "Opera GX", "opera.exe")],
    vivaldi: [
      path.join(local, "Vivaldi", "Application", "vivaldi.exe"),
      path.join(pf, "Vivaldi", "Application", "vivaldi.exe"),
    ],
    code: vscode,
    vscode: vscode,
    "vs code": vscode,
    spotify: [
      path.join(roaming, "Spotify", "Spotify.exe"),
      path.join(pf86, "Spotify", "Spotify.exe"),
    ],
    steam: [
      path.join(pf86, "Steam", "steam.exe"),
      path.join(pf, "Steam", "steam.exe"),
    ],
  };
  return map[norm] ?? [];
}

function startMenuDirs(): string[] {
  return [
    path.join(process.env.APPDATA ?? "", "Microsoft", "Windows", "Start Menu", "Programs"),
    path.join(process.env.ProgramData ?? "C:\\ProgramData", "Microsoft", "Windows", "Start Menu", "Programs"),
    path.join(process.env.USERPROFILE ?? os.homedir(), "Desktop"),
    path.join(process.env.PUBLIC ?? "C:\\Users\\Public", "Desktop"),
  ].filter((dir) => dir && fs.existsSync(dir));
}

function findShortcut(norm: string): string | null {
  const wanted = norm.replace(/\s+/g, " ").trim();
  if (!wanted) return null;
  const queue: Array<{ dir: string; depth: number }> = startMenuDirs().map((dir) => ({ dir, depth: 0 }));
  let containsMatch: string | null = null;
  let visited = 0;
  while (queue.length > 0 && visited < 4000) {
    const { dir, depth } = queue.shift()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      visited++;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (depth < 5) queue.push({ dir: full, depth: depth + 1 });
        continue;
      }
      if (!entry.name.toLowerCase().endsWith(".lnk")) continue;
      const baseNorm = normalizeAppName(entry.name);
      if (baseNorm === wanted) return full;
      if (
        !containsMatch &&
        wanted.length >= 4 &&
        (baseNorm.includes(wanted) || wanted.includes(baseNorm))
      ) {
        containsMatch = full;
      }
    }
  }
  return containsMatch;
}

/** Resuelve el nombre de una aplicación a una ruta/ejecutable/comando existente. */
export function resolveApplication(input: string): ResolvedApp | null {
  const raw = input.trim().replace(/^["']+|["']+$/g, "");
  if (!raw) return null;

  if ((raw.includes("\\") || raw.includes("/")) && fs.existsSync(raw)) {
    const ext = path.extname(raw).toLowerCase();
    if (ext === ".lnk") return { kind: "lnk", target: raw, label: path.basename(raw, ext) };
    if (ext === ".exe" || ext === "") {
      return { kind: "exe", target: raw, label: path.basename(raw, ext) };
    }
    return null;
  }

  const norm = normalizeAppName(raw);
  if (!norm) return null;

  for (const candidate of appCandidatePaths(norm)) {
    if (fs.existsSync(candidate)) {
      return { kind: "exe", target: candidate, label: path.basename(candidate, path.extname(candidate)) };
    }
  }
  const builtin = BUILTIN_COMMANDS[norm];
  if (builtin) return { kind: "command", target: builtin, label: raw };
  const lnk = findShortcut(norm);
  if (lnk) return { kind: "lnk", target: lnk, label: path.basename(lnk, ".lnk") };
  return null;
}

function launchResolvedApp(app: ResolvedApp): Promise<void> {
  return new Promise((resolve, reject) => {
    const child =
      app.kind === "exe"
        ? spawn(app.target, [], {
            detached: true,
            stdio: "ignore",
            cwd: path.dirname(app.target),
          })
        : spawn("cmd", ["/C", "start", "", app.target], {
            detached: true,
            stdio: "ignore",
            windowsHide: true,
          });
    let settled = false;
    child.once("error", (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    });
    child.once("spawn", () => {
      if (settled) return;
      settled = true;
      child.unref();
      resolve();
    });
  });
}

// ---------------------------------------------------------------------------
// Ejecución de herramientas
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
    case "list_open_windows":
      return toolListOpenWindows(args);
    case "manage_window":
      return manageWindowText(args);
    case "inspect_window":
      return inspectWindowText(args);
    case "read_screen":
      return readScreenText(args);
    case "mouse_action":
      return mouseActionText(args);
    case "keyboard_action":
      return keyboardActionText(args);
    case "close_application":
      return toolCloseApplication(args);
    case "open_url":
      return toolOpenUrl(args);
    case "play_music":
      return toolPlayMusic(args);
    case "list_directory":
      return toolListDirectory(args);
    case "read_text_file":
      return toolReadTextFile(args);
    case "search_files":
      return toolSearchFiles(args);
    case "write_text_file":
      return toolWriteTextFile(args);
    case "run_powershell":
      return toolRunPowershell(store, args);
    case "take_screenshot":
      return toolTakeScreenshot();
    case "remember_fact":
      return toolRememberFact(store, args);
    case "delegate_to_opencode":
      return toolDelegateToOpencode(store, args);
    case "self_modify":
      return toolSelfModify(store, args);
    case "restart_xarman":
      return toolRestartXarman(args);
    case "set_bass_boost":
      return toolSetBassBoost(store, args);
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

async function toolOpenApplication(args: Record<string, unknown>): Promise<string> {
  const name = argStr(args, "name");
  if (!name) throw new Error("Falta el parámetro 'name'.");
  if (/[&|;<>^%"'\r\n]/.test(name)) throw new Error("Nombre de aplicación no permitido.");
  const resolved = resolveApplication(name);
  if (!resolved) {
    throw new Error(
      `No encontré la aplicación '${name}'. ¿Está instalada? Puedes usar list_open_windows o darme su nombre exacto.`,
    );
  }
  try {
    await launchResolvedApp(resolved);
  } catch (error) {
    throw new Error(
      `No se pudo abrir '${name}': ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return `Aplicación abierta: ${resolved.label}`;
}

async function toolListOpenWindows(args: Record<string, unknown> = {}): Promise<string> {
  return listOpenWindowsText(args);
}

const BROWSER_PROCESSES = [
  "chrome",
  "msedge",
  "firefox",
  "brave",
  "opera",
  "opera_gx",
  "vivaldi",
];

const CLOSE_ALIASES: Record<string, string[]> = {
  browser: BROWSER_PROCESSES,
  navegador: BROWSER_PROCESSES,
  navegadores: BROWSER_PROCESSES,
  "el navegador": BROWSER_PROCESSES,
  edge: ["msedge"],
  msedge: ["msedge"],
  "microsoft edge": ["msedge"],
  chrome: ["chrome"],
  "google chrome": ["chrome"],
  brave: ["brave"],
  firefox: ["firefox"],
  opera: ["opera", "opera_gx"],
  "opera gx": ["opera_gx"],
  vivaldi: ["vivaldi"],
  notepad: ["notepad"],
  "bloc de notas": ["notepad"],
  calculadora: ["CalculatorApp", "calc", "Calculator"],
  calc: ["CalculatorApp", "calc", "Calculator"],
  spotify: ["Spotify"],
  discord: ["Discord"],
  whatsapp: ["WhatsApp"],
  telegram: ["Telegram"],
  code: ["Code"],
  vscode: ["Code"],
  "vs code": ["Code"],
  opencode: ["OpenCode", "opencode"],
  "open code": ["OpenCode", "opencode"],
  steam: ["steam"],
  "epic games": ["EpicGamesLauncher"],
  word: ["WINWORD"],
  excel: ["EXCEL"],
  powerpoint: ["POWERPNT"],
  paint: ["mspaint"],
};

async function toolCloseApplication(args: Record<string, unknown>): Promise<string> {
  const raw = argStr(args, "name");
  if (!raw) throw new Error("Falta el parámetro 'name'.");
  const norm = normalizeAppName(raw);
  let targets = CLOSE_ALIASES[norm];
  if (!targets) {
    if (!/^[A-Za-z0-9_.-]+$/.test(raw)) {
      throw new Error("Nombre de aplicación no permitido para cerrar.");
    }
    targets = [raw];
  }

  const script =
    "[Console]::OutputEncoding=[Text.Encoding]::UTF8; " +
    "$ErrorActionPreference='SilentlyContinue'; " +
    "$targets = $env:XARMAN_CLOSE_TARGETS | ConvertFrom-Json; " +
    "$protected = @('explorer','svchost','lsass','csrss','wininit','winlogon','services','system','registry','smss','dwm','taskhostw','sihost','fontdrvhost','conhost','searchhost','startmenuexperiencehost','shellexperiencehost','textinputhost','applicationframehost','node','powershell','pwsh','cmd','wscript','xarman'); " +
    "$closed=@(); $skipped=@(); " +
    "foreach ($t in $targets) { " +
    "  $name=[string]$t; $low=$name.ToLower(); " +
    "  if ($protected -contains $low) { $skipped += \"$name (protegido)\"; continue } " +
    "  if ($low -eq 'msedge' -or $low -eq 'chrome') { " +
    "    $hostProc = Get-CimInstance Win32_Process -Filter \"Name='$name.exe'\" | Where-Object { $_.CommandLine -match '--app=http://(127\\.0\\.0\\.1|localhost):\\d+' }; " +
    "    if ($hostProc) { $skipped += \"$name (aloja la ventana de Xarman)\"; continue } " +
    "  } " +
    "  $procs=@(Get-Process -Name $name -ErrorAction SilentlyContinue); " +
    "  if ($procs.Count -eq 0) { continue } " +
    "  $count=$procs.Count; " +
    "  $procs | Stop-Process -Force -ErrorAction SilentlyContinue; " +
    "  $closed += \"$name ($count)\"; " +
    "} " +
    "if ($closed.Count -gt 0) { Write-Output ('Cerrados: ' + ($closed -join ', ')) } else { Write-Output 'No habia procesos abiertos que cerrar.' }; " +
    "if ($skipped.Count -gt 0) { Write-Output ('No cerrados: ' + ($skipped -join ', ')) }";

  const result = await runProcess(
    "powershell",
    ["-NoProfile", "-NonInteractive", "-Command", script],
    {
      env: { ...process.env, XARMAN_CLOSE_TARGETS: JSON.stringify(targets) },
      timeoutMs: 20_000,
    },
  );
  if (result.timedOut) throw new Error("Cerrar la aplicación tardó demasiado.");
  const { text, code } = combineOutput(result);
  if (code !== 0) {
    throw new Error(`No se pudo cerrar la aplicación: ${result.stderr.trim() || text}`);
  }
  return text;
}

const YOUTUBE_BROWSER_PROCESSES = new Set([
  "brave",
  "chrome",
  "msedge",
  "firefox",
  "opera",
  "opera_gx",
  "vivaldi",
]);

let lastYoutubeWindowId: number | null = null;

export function isYoutubeWindowTitle(title: string): boolean {
  const t = title.toLowerCase();
  if (/google search|bing|duckduckgo/.test(t)) return false;
  return /(^|[\s\-–—(])youtube([\s\-–—)]|$)/.test(t) || t.includes("youtube music");
}

function isYoutubeUrl(url: string): boolean {
  return /^https?:\/\/([\w-]+\.)*(youtube\.com|youtu\.be|music\.youtube\.com)(\/|$)/i.test(url);
}

/** Busca una ventana de navegador con YouTube abierto para reutilizarla en vez de abrir otra. */
async function findYoutubeBrowserWindow(): Promise<DesktopWindow | null> {
  try {
    const { windows } = await listDesktopWindows();
    const candidates = windows.filter(
      (w) => YOUTUBE_BROWSER_PROCESSES.has(w.process.toLowerCase()) && isYoutubeWindowTitle(w.title),
    );
    if (candidates.length === 0) {
      lastYoutubeWindowId = null;
      return null;
    }
    const tracked =
      lastYoutubeWindowId !== null
        ? candidates.find((w) => w.id === lastYoutubeWindowId)
        : undefined;
    const chosen = tracked ?? candidates.find((w) => !w.minimized) ?? candidates[0];
    lastYoutubeWindowId = chosen.id;
    return chosen;
  } catch {
    return null;
  }
}

async function toolOpenUrl(args: Record<string, unknown>): Promise<string> {
  const url = argStr(args, "url");
  if (!/^https?:\/\//i.test(url)) {
    throw new Error("Solo se permiten URLs que empiecen por http:// o https://.");
  }
  if (/[\s"'\x00-\x1f]/.test(url)) throw new Error("URL inválida.");
  if (isYoutubeUrl(url)) {
    const existing = await findYoutubeBrowserWindow();
    if (existing) {
      try {
        await navigateWindowToUrl(String(existing.id), url);
        return `URL abierta en la ventana de YouTube ya existente (${existing.process}): ${url}`;
      } catch {
        /* si no se pudo manipular, se abre de forma normal */
      }
    }
  }
  launchDetachedWindows([url]);
  return `URL abierta en el navegador: ${url}`;
}

const YOUTUBE_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

/** Extrae el primer ID de video de YouTube (11 caracteres) del HTML de búsqueda. */
export function extractFirstYoutubeVideoId(html: string): string | null {
  const cleaned = html.replace(/\\u0026/g, "&").replace(/&amp;/g, "&");
  const patterns = [
    /"videoId"\s*:\s*"([A-Za-z0-9_-]{11})"/,
    /watch\?v=([A-Za-z0-9_-]{11})/,
    /youtu\.be\/([A-Za-z0-9_-]{11})/,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(cleaned);
    if (match) return match[1];
  }
  return null;
}

/** Busca en YouTube (HTML) y, si falla, en DuckDuckGo el primer video para la consulta. */
export async function findFirstYoutubeVideoId(query: string): Promise<string | null> {
  const searchUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`;
  try {
    const response = await fetch(searchUrl, {
      headers: {
        "User-Agent": YOUTUBE_UA,
        "Accept-Language": "es-ES,es;q=0.9,en;q=0.8",
      },
      signal: AbortSignal.timeout(15_000),
    });
    if (response.ok) {
      const html = await response.text();
      const id = extractFirstYoutubeVideoId(html);
      if (id) return id;
    }
  } catch {
    /* intentamos el respaldo */
  }

  try {
    const ddgUrl = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(`site:youtube.com/watch ${query}`)}`;
    const response = await fetch(ddgUrl, {
      headers: { "User-Agent": YOUTUBE_UA },
      signal: AbortSignal.timeout(15_000),
    });
    if (response.ok) {
      const html = await response.text();
      return extractFirstYoutubeVideoId(html);
    }
  } catch {
    /* sin resultados */
  }
  return null;
}

async function toolPlayMusic(args: Record<string, unknown>): Promise<string> {
  const query = argStr(args, "query");
  if (!query) throw new Error("Falta el parámetro 'query'.");
  if (query.length > 200) throw new Error("La búsqueda de música es demasiado larga.");

  const videoId = await findFirstYoutubeVideoId(query);
  const targetUrl = videoId
    ? `https://www.youtube.com/watch?v=${videoId}&autoplay=1`
    : `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`;

  const existing = await findYoutubeBrowserWindow();
  if (existing) {
    try {
      await navigateWindowToUrl(String(existing.id), targetUrl);
      if (videoId) {
        return `Reproduciendo en la ventana de YouTube ya abierta (${existing.process}): ${query} (https://www.youtube.com/watch?v=${videoId})`;
      }
      return `No encontré un video directo; usé la ventana de YouTube ya abierta para buscar: ${query}`;
    } catch (error) {
      launchDetachedWindows([targetUrl]);
      const detail = error instanceof Error ? error.message : String(error);
      return `No se pudo reutilizar la ventana de YouTube (${detail}); abrí una nueva para: ${query}`;
    }
  }

  launchDetachedWindows([targetUrl]);
  if (videoId) {
    return `Reproduciendo en YouTube: ${query} (https://www.youtube.com/watch?v=${videoId})`;
  }
  return `No encontré un video directo; abrí los resultados de YouTube para: ${query}`;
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
  if (total > 250) lines.push(`… y ${total - 250} elementos más.`);
  return lines.join("\n");
}

function toolReadTextFile(args: Record<string, unknown>): string {
  const file = resolveInHome(argStr(args, "path"));
  const stat = fs.statSync(file);
  if (stat.isDirectory()) throw new Error("La ruta es una carpeta, no un archivo.");
  if (stat.size > 512 * 1024) throw new Error("El archivo es demasiado grande (máximo 512 KB).");
  const text = fs.readFileSync(file, "utf8");
  return `Archivo: ${stripLongPrefix(file)}\n\n${truncate(text, 24_000)}`;
}

function toolSearchFiles(args: Record<string, unknown>): string {
  const query = argStr(args, "query").toLowerCase();
  if (!query) throw new Error("Falta el parámetro 'query'.");
  const root = resolveInHome(argStr(args, "path"));
  if (!fs.statSync(root).isDirectory()) throw new Error("La ruta de búsqueda no es una carpeta.");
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
  if (content.length > 400_000) throw new Error("El contenido es demasiado grande (máximo ~400 KB).");
  const target = resolveInHomeForWrite(rawPath);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content, "utf8");
  return `Archivo guardado: ${stripLongPrefix(target)} (${content.length} caracteres)`;
}

/** Comandos catastróficos que se bloquean siempre en modo autónomo (sin humano aprobando). */
const CATASTROPHIC_COMMANDS: Array<{ pattern: RegExp; reason: string }> = [
  { pattern: /\bformat(?:\.com)?\s+(?:-volume\b|[a-z]:)/i, reason: "formatear una unidad" },
  {
    pattern: /\b(?:format-volume|clear-disk|initialize-disk|remove-partition)\b/i,
    reason: "borrar o inicializar discos/particiones",
  },
  { pattern: /\bdiskpart\b/i, reason: "usar diskpart" },
  {
    pattern:
      /\b(?:remove-item|ri|rm|del|erase|rd|rmdir)\b[^\r\n]*(?:["']?[a-z]:[\\/](?:\s|["']|$|\*)|\\(?:windows|program files|program files \(x86\))(?:\b|[\\/])|\\users(?:\\[^\\\s"']+)?(?=\s|["']|$|[;|)])|\$env:(?:systemroot|windir|programfiles|userprofile)\b)/i,
    reason: "borrado masivo o de carpetas del sistema/usuarios",
  },
  {
    pattern: /\breg(?:\.exe)?\s+delete\s+(?:hklm|hkcr|hku)\b/i,
    reason: "borrar claves del registro del sistema",
  },
  {
    pattern: /\b(?:set-mppreference|add-mppreference|disable-netfirewallrule|set-netfirewallprofile|netsh\s+advfirewall\s+set|bcdedit|vssadmin\s+delete|cipher\s+\/w)\b/i,
    reason: "desactivar protecciones del sistema o modificar el arranque",
  },
];

function guardPowerShellCommand(store: Store, command: string): void {
  if ((store.settings.permission_mode || "autonomous") !== "autonomous") return;
  for (const rule of CATASTROPHIC_COMMANDS) {
    if (rule.pattern.test(command)) {
      throw new Error(
        `Bloqueado automáticamente por seguridad en modo autónomo: ${rule.reason}. Si de verdad lo necesitas, cámbialo manualmente o usa temporalmente el modo "Preguntar siempre" en Ajustes.`,
      );
    }
  }
}

async function toolRunPowershell(store: Store, args: Record<string, unknown>): Promise<string> {
  const command = argStr(args, "command");
  if (!command) throw new Error("Falta el parámetro 'command'.");
  guardPowerShellCommand(store, command);
  const secs = argInt(args, "timeout_secs", 30, 1, 120);
  const cwdRaw = argStr(args, "cwd");
  const cwd = cwdRaw ? resolveInHome(cwdRaw) : os.homedir();

  const result = await runProcess(
    "powershell",
    ["-NoProfile", "-NonInteractive", "-Command", command],
    { cwd, timeoutMs: secs * 1000 },
  );
  if (result.timedOut) {
    throw new Error(`El comando excedió el tiempo límite de ${secs}s y fue cancelado.`);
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
  if (result.timedOut) throw new Error("La captura de pantalla tardó demasiado.");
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
  if (!stored) throw new Error("No se pudo guardar: memoria llena o datos inválidos.");
  return `Recordado: [${category || "notes"}] ${key} = ${value}`;
}

async function resolveOpencodeCli(store: Store): Promise<string | null> {
  const configured = String(store.settings.opencode_command || "opencode")
    .trim()
    .replace(/^["']|["']$/g, "");
  const local = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
  const isPathLike = Boolean(
    configured && (configured.includes("\\") || configured.includes("/") || /^[a-z]:/i.test(configured)),
  );
  const isDefaultName = !configured || /^opencode(-cli)?(\.exe|\.cmd)?$/i.test(configured);
  const candidates: string[] = [];
  if (isPathLike) candidates.push(configured);
  if (isDefaultName) {
    candidates.push(
      path.join(local, "Programs", "ai.opencode.desktop", "opencode-cli.exe"),
      path.join(local, "Programs", "OpenCode", "opencode-cli.exe"),
      path.join(local, "Programs", "opencode", "opencode-cli.exe"),
      path.join(local, "Programs", "ai.opencode.desktop", "opencode.exe"),
    );
  }
  for (const candidate of candidates) {
    try {
      if (candidate && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
    } catch {
      /* seguir buscando */
    }
  }
  const names = isDefaultName
    ? [configured, "opencode-cli.exe", "opencode.exe", "opencode"]
    : [configured];
  for (const name of names) {
    if (!name || /[&|;<>^%"\r\n]/.test(name)) continue;
    const found = await runProcess("cmd", ["/C", `where ${name}`], { timeoutMs: 8000 });
    if (found.code !== 0) continue;
    const hit = found.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line && fs.existsSync(line));
    if (hit) return hit;
  }
  return null;
}

function parseOpencodeText(stdout: string): string {
  const texts: string[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) continue;
    try {
      const event = JSON.parse(trimmed) as {
        type?: string;
        part?: { type?: string; text?: string };
      };
      if (event.type === "text" && typeof event.part?.text === "string") {
        texts.push(event.part.text);
      }
    } catch {
      /* línea no JSON */
    }
  }
  return texts.join("\n").trim();
}

async function runOpencodeAgent(
  store: Store,
  prompt: string,
  cwd: string,
  timeoutMs: number,
): Promise<string> {
  const cli = await resolveOpencodeCli(store);
  if (!cli) {
    throw new Error(
      "OpenCode CLI no está instalado o no se encontró. Instala OpenCode Desktop/CLI o escribe su ruta en Ajustes → Agente y seguridad → Comando de OpenCode CLI.",
    );
  }
  const safePrompt = prompt.replace(/\0/g, "").slice(0, 14_000);
  const result = await runProcess(
    cli,
    ["run", "--auto", "--archived", "--format", "json", safePrompt],
    { cwd, timeoutMs },
  );
  const { text, code } = combineOutput(result);
  if (result.timedOut) {
    throw new Error(`OpenCode superó el tiempo límite (${Math.round(timeoutMs / 1000)} s); la tarea fue cancelada.`);
  }
  if (code !== 0) {
    throw new Error(`OpenCode terminó con error (código ${code ?? -1}):\n${truncate(text, 6000)}`);
  }
  const summary = parseOpencodeText(result.stdout) || truncate(text, 6000);
  return summary.slice(0, 8000);
}

async function toolDelegateToOpencode(store: Store, args: Record<string, unknown>): Promise<string> {
  const goal = argStr(args, "goal");
  if (!goal) throw new Error("Falta el parámetro 'goal'.");
  const summary = await runOpencodeAgent(store, goal, os.homedir(), 300_000);
  return `[OpenCode]\n${truncate(summary, 8000)}`;
}

async function toolSelfModify(store: Store, args: Record<string, unknown>): Promise<string> {
  const goal = argStr(args, "goal");
  if (!goal) throw new Error("Falta el parámetro 'goal'.");
  if (goal.length > 6000) throw new Error("La instrucción es demasiado larga (máximo 6.000 caracteres).");
  const root = xarmanProjectRoot();
  if (!isXarmanProject(root)) {
    throw new Error(`No encontré el código fuente de XARMAN en la carpeta del proyecto (${root}).`);
  }

  const prompt =
    `Estás trabajando en el código fuente de XARMAN, un asistente de escritorio para Windows ` +
    `(React + TypeScript + Node + scripts PowerShell/Python) ubicado en esta carpeta (${root}).\n` +
    `El usuario de XARMAN dio esta instrucción para modificar la propia aplicación:\n` +
    `"""\n${goal}\n"""\n\n` +
    `Trabaja de forma autónoma y completa:\n` +
    `1. Explora el código necesario (src/, server/src/, scripts/, tests/, README.md) y haz cambios quirúrgicos compatibles con la arquitectura y el estilo existentes.\n` +
    `2. Implementa el cambio pedido de punta a punta (backend, UI, ajustes, scripts, pruebas y documentación si aplica), sin dejar TODO ni stubs ni funciones falsas.\n` +
    `3. Mantén la interfaz y la voz en español, y conserva todo lo que ya funciona. No toques datos de usuario en %APPDATA%\\Xarman, claves, secretos ni archivos .env. No hagas git commit ni git push. No cierres ni reinicies XARMAN.\n` +
    `4. Ejecuta las pruebas relevantes y verifica que \`npm run typecheck\` y \`npm run build\` terminen correctamente.\n` +
    `5. Al final responde en español con un resumen breve y concreto de lo que cambiaste, los archivos tocados y qué pruebas pasaron.\n`;

  const summary = await runOpencodeAgent(store, prompt, root, 600_000);

  // Verificación final independiente: el cambio debe compilar y tipar bien.
  for (const command of ["npm run typecheck", "npm run build"]) {
    const check = await runProcess("cmd", ["/C", command], { cwd: root, timeoutMs: 240_000 });
    if (check.timedOut) {
      throw new Error(`El cambio se aplicó pero '${command}' superó el tiempo límite.`);
    }
    if (check.code !== 0) {
      const { text } = combineOutput(check);
      throw new Error(
        `El cambio se aplicó pero falló '${command}' (código ${check.code ?? -1}). Corrige el error:\n${truncate(text, 4000)}`,
      );
    }
  }

  let changed = "";
  try {
    const status = await runProcess("git", ["status", "--short"], { cwd: root, timeoutMs: 10_000 });
    if (status.code === 0 && status.stdout.trim()) changed = status.stdout.trim().slice(0, 2000);
  } catch {
    /* sin git disponible */
  }

  return (
    `XARMAN se modificó correctamente.\n\nResumen del agente de programación:\n${truncate(summary, 6000)}` +
    (changed ? `\n\nArchivos con cambios:\n${changed}` : "") +
    `\n\nTypeScript y compilación pasaron. Para aplicar los cambios en la instancia en ejecución usa restart_xarman.`
  );
}

function toolRestartXarman(args: Record<string, unknown>): string {
  const seconds = argInt(args, "delay_seconds", 7, 2, 30);
  if (!scheduleXarmanRestart(seconds * 1000)) {
    throw new Error("El reinicio ordenado solo está disponible ejecutando XARMAN como aplicación.");
  }
  return `Reinicio de XARMAN programado en ${seconds} segundos: la ventana actual se cerrará y se abrirá de nuevo con la versión actualizada.`;
}

function toolSetBassBoost(store: Store, args: Record<string, unknown>): string {
  const raw = args.enabled;
  const status =
    typeof raw === "boolean" ? setBassBoost(store, raw) : toggleBassBoost(store);
  return status.enabled
    ? "Modo bajo activado: refuerzo de graves aplicado en todo el audio del PC con Equalizer APO."
    : "Modo bajo desactivado: el audio del PC vuelve a sonar plano.";
}
