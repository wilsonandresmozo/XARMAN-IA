import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import path from "node:path";
import { broadcast } from "./events";
import { speakOnPc } from "./pcSpeech";
import type { Store } from "./state";

/**
 * Modo guardián anti-tamper:
 *  - Un helper de PowerShell/C# instala hooks globales de ratón/teclado de bajo nivel
 *    y avisa solo de entradas FÍSICAS (ignora las inyectadas por XARMAN: teclas
 *    multimedia, navegación de YouTube, etc.).
 *  - Al detectar a alguien tocando el PC: XARMAN se pone rojo (activity=error) y
 *    habla con su voz configurada en los altavoces del PC.
 */

const COOLDOWN_MS = 25_000;
const MIN_ALARM_MS = 7000;
export const GUARDIAN_PHRASE =
  "¡Me estás tocando sin autorización! ¡Señor, me están tocando sin autorización! ¡Tú no eres mi dueño! ¡Jajajajaja!";

let child: ChildProcessWithoutNullStreams | null = null;
let buffer = "";
let activeStore: Store | null = null;
let lastTriggerAt = 0;
let alarmSeq = 0;

function guardianScriptPath(): string {
  return path.resolve(__dirname, "..", "scripts", "guardian.ps1");
}

function handleTamper(kind: string, detail: string): void {
  const store = activeStore;
  if (!store || !store.settings.guardian_enabled) return;
  const now = Date.now();
  if (now - lastTriggerAt < COOLDOWN_MS) return;
  lastTriggerAt = now;
  triggerGuardianAlarm(store, kind, detail);
}

function startProcess(store: Store): void {
  if (child && child.exitCode === null && !child.killed) return;
  activeStore = store;
  let proc: ChildProcessWithoutNullStreams;
  try {
    proc = spawn(
      "powershell",
      [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        guardianScriptPath(),
      ],
      { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] },
    );
  } catch {
    return;
  }
  child = proc;
  buffer = "";
  proc.stdout.setEncoding("utf8");
  proc.stdout.on("data", (chunk: string) => {
    buffer += chunk;
    let newline = buffer.indexOf("\n");
    while (newline >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      newline = buffer.indexOf("\n");
      if (!line.startsWith("@@XARMAN@@")) continue;
      try {
        const msg = JSON.parse(line.slice("@@XARMAN@@".length)) as {
          event?: string;
          kind?: string;
          detail?: string;
        };
        if (msg.event === "tamper") {
          handleTamper(String(msg.kind ?? "mouse"), String(msg.detail ?? ""));
        }
      } catch {
        /* línea malformada */
      }
    }
  });
  proc.stderr.on("data", () => {
    /* advertencias del helper: ignorar */
  });
  proc.on("exit", () => {
    if (child === proc) child = null;
  });
  proc.on("error", () => {
    if (child === proc) child = null;
  });
}

function stopProcess(): void {
  const proc = child;
  child = null;
  if (proc) {
    try {
      proc.kill();
    } catch {
      /* ignorar */
    }
  }
}

/** Arranca o detiene el detector según los ajustes. */
export function syncGuardian(store: Store): void {
  activeStore = store;
  if (!store.settings.guardian_enabled) {
    stopProcess();
    return;
  }
  startProcess(store);
}

export function disposeGuardian(): void {
  stopProcess();
  activeStore = null;
}

/** Lanza la alarma (por detección física o botón «Probar alarma»). */
export function triggerGuardianAlarm(store: Store, kind = "test", detail = "manual"): void {
  const seq = ++alarmSeq;
  const startedAt = Date.now();
  lastTriggerAt = startedAt;
  broadcast("guardian-tamper", { kind, detail, at: startedAt });
  const finish = () => {
    const wait = Math.max(0, MIN_ALARM_MS - (Date.now() - startedAt));
    const timer = setTimeout(() => {
      if (seq === alarmSeq) broadcast("guardian-tamper-end", { at: Date.now() });
    }, wait);
    timer.unref?.();
  };
  if (store.settings.voice_enabled === false) {
    finish();
    return;
  }
  void speakOnPc(store, GUARDIAN_PHRASE)
    .catch(() => false)
    .finally(finish);
}
