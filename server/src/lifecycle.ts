/** Puente para que las herramientas pidan un reinicio ordenado del servidor local. */

export type RestartHandler = (delayMs: number) => void;

let restartHandler: RestartHandler | null = null;

export function registerRestartHandler(handler: RestartHandler | null): void {
  restartHandler = handler;
}

export function scheduleXarmanRestart(delayMs = 7000): boolean {
  if (!restartHandler) return false;
  const safe = Math.min(30_000, Math.max(1000, Math.round(delayMs)));
  restartHandler(safe);
  return true;
}
