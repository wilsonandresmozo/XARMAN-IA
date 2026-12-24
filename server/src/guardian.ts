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
export const GUARDIAN_PAUSE_MS = 5 * 60 * 1000;
export const GUARDIAN_PHRASE =
  "¡Me estás tocando sin autorización! ¡Señor, me están tocando sin autorización! ¡Tú no eres mi dueño!";

function normalizePhrase(text: string): string {
  return String(text ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Órdenes habladas/escritas desde el celular para pausar la alarma antes de tocar el PC. */
export function isGuardianPausePhrase(text: string): boolean {
  const t = normalizePhrase(text);
  if (!t) return false;
  if (/\b(desactiv|paus|apag|quit|desconect)\w*\s+(el\s+|la\s+)?(modo\s+)?(guardian|alarma)/.test(t)) {
    return true;
  }
  if (/\b(guardian|alarma)\w*\s+(off|pausad\w*|desactivad\w*|apagad\w*)/.test(t)) return true;
  if (/\bno\s+(me\s+)?(suene|sonar|suenes)\b.*\b(alarma|guardian)/.test(t)) return true;
  if (
    /\b(voy a|boy a|permiso para|dejame|necesito|quiero)\b.*\b(manipular|tocar|usar|mover|revisar|trabajar en)\b.*\b(pc|computador|computadora|equipo|portatil|laptop)\b/.test(
      t,
    )
  ) {
    return true;
  }
  if (/\bpermiso\b.*\b(tocar|manipular|usar)\b.*\b(pc|computador|equipo)\b/.test(t)) return true;
  return false;
}

/** Órdenes desde el celular para reactivar la vigilancia antes de tiempo. */
export function isGuardianResumePhrase(text: string): boolean {
  const t = normalizePhrase(text);
  if (!t) return false;
  if (
    /\b(activ|reactiv|pon|volver a activar)\w*\s+(el\s+|la\s+)?(modo\s+)?(guardian|alarma)/.test(t)
  ) {
    return true;
  }
  if (/\bguardian\b.*\b(on|activad\w*|activo)\b/.test(t)) return true;
  if (/\bya\s+(termine|salgo|sali|deje|deje de tocar|deje el)\b.*\b(pc|computador|equipo|portatil)\b/.test(t)) {
    return true;
  }
  return false;
}

let child: ChildProcessWithoutNullStreams | null = null;
let buffer = "";
let activeStore: Store | null = null;
let lastTriggerAt = 0;
let alarmSeq = 0;
let pausedUntil = 0;
let pauseTimer: NodeJS.Timeout | null = null;

export function guardianPausedUntil(): number {
  return Date.now() < pausedUntil ? pausedUntil : 0;
}

export function pauseGuardian(seconds = Math.round(GUARDIAN_PAUSE_MS / 1000)): number {
  const safe = Math.min(3600, Math.max(10, Math.round(seconds)));
  pausedUntil = Date.now() + safe * 1000;
  if (pauseTimer) clearTimeout(pauseTimer);
  pauseTimer = setTimeout(() => {
    pauseTimer = null;
    pausedUntil = 0;
    lastTriggerAt = 0;
    broadcast("guardian-status", {
      enabled: activeStore?.settings.guardian_enabled === true,
      paused: false,
      paused_until: 0,
      auto_resumed: true,
      at: Date.now(),
    });
  }, safe * 1000);
  pauseTimer.unref?.();
  broadcast("guardian-status", {
    enabled: activeStore?.settings.guardian_enabled === true,
    paused: true,
    paused_until: pausedUntil,
    at: Date.now(),
  });
  return pausedUntil;
}

export function resumeGuardian(): void {
  if (pauseTimer) {
    clearTimeout(pauseTimer);
    pauseTimer = null;
  }
  pausedUntil = 0;
  lastTriggerAt = 0;
  if (activeStore) syncGuardian(activeStore);
  broadcast("guardian-status", {
    enabled: activeStore?.settings.guardian_enabled === true,
    paused: false,
    paused_until: 0,
    at: Date.now(),
  });
}

function guardianScriptPath(): string {
  return path.resolve(__dirname, "..", "scripts", "guardian.ps1");
}

function handleTamper(kind: string, detail: string): void {
  const store = activeStore;
  if (!store || !store.settings.guardian_enabled) return;
  if (Date.now() < pausedUntil) return;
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
    if (pauseTimer) {
      clearTimeout(pauseTimer);
      pauseTimer = null;
    }
    pausedUntil = 0;
    return;
  }
  startProcess(store);
}

export function disposeGuardian(): void {
  stopProcess();
  if (pauseTimer) {
    clearTimeout(pauseTimer);
    pauseTimer = null;
  }
  pausedUntil = 0;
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
