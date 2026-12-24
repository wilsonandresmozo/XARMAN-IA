import { spawn, type ChildProcess, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { broadcast } from "./events";
import { speakOnPc, stopPcSpeech } from "./pcSpeech";
import type { Store } from "./state";

/**
 * Modo guardián anti-tamper:
 *  - Un helper de PowerShell/C# instala hooks globales de ratón/teclado de bajo nivel
 *    y avisa solo de entradas FÍSICAS (ignora las inyectadas por XARMAN: teclas
 *    multimedia, navegación de YouTube, etc.).
 *  - Al detectar a alguien tocando el PC: se abre una esfera roja a pantalla completa
 *    que no se puede minimizar ni cerrar desde el PC, XARMAN se pone rojo y habla con
 *    su voz configurada. Todo sigue activo hasta que el dueño autoriza desde el celular.
 */

const COOLDOWN_MS = 25_000;
export const GUARDIAN_PAUSE_MS = 2 * 60 * 1000;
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

/** Órdenes habladas/escritas desde el celular para pausar/autorizar y tocar el PC. */
export function isGuardianPausePhrase(text: string): boolean {
  const t = normalizePhrase(text);
  if (!t) return false;
  if (/\b(te autorizo|autorizo|autorizado|autorizada|permiso concedido|autorizacion concedida)\b/.test(t)) {
    return true;
  }
  if (/\bya puedes (salir|parar|quitarte|apagarte|dejar|quitar)\b/.test(t)) return true;
  if (/\b(esta bien|ok|vale|listo)\b.*\b(puedes salir|ya puedes|autorizado|quita)\b/.test(t)) return true;
  if (/\b(desactiv|paus|apag|quit|desconect|saca|sacar)\w*\s+(eso|esta|esta|la|el)?\s*(modo\s+)?(guardian|alarma|esfera|pantalla)\b/.test(t)) {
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
let alarmActive = false;
let alarmWindow: ChildProcess | null = null;
let pausedUntil = 0;
let pauseTimer: NodeJS.Timeout | null = null;

export function guardianPausedUntil(): number {
  return Date.now() < pausedUntil ? pausedUntil : 0;
}

export function guardianAlarmActive(): boolean {
  return alarmActive;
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

/** Autorización desde el celular: quita la pantalla roja, detiene la voz y pausa 2 min. */
export function authorizeGuardian(
  _store: Store,
  seconds = Math.round(GUARDIAN_PAUSE_MS / 1000),
): boolean {
  const wasActive = alarmActive;
  alarmActive = false;
  alarmSeq++;
  lastTriggerAt = 0;
  stopGuardianAlarmWindow();
  if (wasActive) {
    try {
      stopPcSpeech();
    } catch {
      /* ignorar */
    }
    broadcast("guardian-tamper-end", { at: Date.now(), authorized: true });
  }
  pauseGuardian(seconds);
  return wasActive;
}

function guardianScriptPath(): string {
  return path.resolve(__dirname, "..", "scripts", "guardian.ps1");
}

function alarmScriptPath(): string {
  return path.resolve(__dirname, "..", "scripts", "guardian-alarm.ps1");
}

/** Solo bloqueamos la pantalla si hay un celular emparejado que pueda autorizar. */
function hasPhoneAuthorization(store: Store): boolean {
  if (store.settings.remote_enabled !== true) return false;
  try {
    const file = path.join(store.dataDir, "remote-devices.json");
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as {
      devices?: Array<{ id?: string; token_hash?: string }>;
    };
    return (
      Array.isArray(parsed.devices) &&
      parsed.devices.some((d) => d && typeof d.id === "string" && typeof d.token_hash === "string")
    );
  } catch {
    return false;
  }
}

function ensureAlarmWindow(store: Store): void {
  if (alarmWindow && alarmWindow.exitCode === null && !alarmWindow.killed) return;
  if (process.env.XARMAN_GUARDIAN_NO_OVERLAY === "1") return;
  if (!hasPhoneAuthorization(store)) return;
  try {
    const proc = spawn(
      "powershell",
      [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        alarmScriptPath(),
      ],
      {
        windowsHide: true,
        stdio: "ignore",
        env: { ...process.env, XARMAN_GUARDIAN_PARENT_PID: String(process.pid) },
      },
    );
    alarmWindow = proc;
    proc.on("exit", () => {
      if (alarmWindow === proc) alarmWindow = null;
    });
    proc.on("error", () => {
      if (alarmWindow === proc) alarmWindow = null;
    });
  } catch {
    alarmWindow = null;
  }
}

function stopGuardianAlarmWindow(): void {
  const proc = alarmWindow;
  alarmWindow = null;
  if (proc) {
    try {
      proc.kill();
    } catch {
      /* ignorar */
    }
  }
}

function handleTamper(kind: string, detail: string): void {
  const store = activeStore;
  if (!store || !store.settings.guardian_enabled) return;
  if (alarmActive) return;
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
    if (alarmActive) {
      alarmActive = false;
      alarmSeq++;
      stopGuardianAlarmWindow();
      try {
        stopPcSpeech();
      } catch {
        /* ignorar */
      }
      broadcast("guardian-tamper-end", { at: Date.now(), disabled: true });
    }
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
  stopGuardianAlarmWindow();
  if (pauseTimer) {
    clearTimeout(pauseTimer);
    pauseTimer = null;
  }
  pausedUntil = 0;
  alarmActive = false;
  activeStore = null;
}

/** Lanza la alarma (por detección física o botón «Probar alarma»). */
export function triggerGuardianAlarm(store: Store, kind = "test", detail = "manual"): void {
  alarmSeq++;
  alarmActive = true;
  lastTriggerAt = Date.now();
  ensureAlarmWindow(store);
  broadcast("guardian-tamper", { kind, detail, at: Date.now() });
  if (store.settings.voice_enabled === false) return;
  void speakOnPc(store, GUARDIAN_PHRASE).catch(() => false);
}
