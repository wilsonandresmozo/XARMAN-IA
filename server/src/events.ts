import { randomUUID } from "node:crypto";
import type { ServerResponse } from "node:http";

export type PermissionDecision = "allow_once" | "allow_always" | "deny";
export type PermissionReply = PermissionDecision | "timeout";

export interface PermissionRequestPayload {
  id: string;
  tool: string;
  risk: "confirm" | "danger";
  args: unknown;
  summary: string;
}

const clients = new Set<ServerResponse>();
const pending = new Map<string, (decision: PermissionReply) => void>();

export function addSseClient(res: ServerResponse): void {
  clients.add(res);
}

export function removeSseClient(res: ServerResponse): void {
  clients.delete(res);
}

export function sseClientCount(): number {
  return clients.size;
}

/** Envía un evento SSE a todas las ventanas conectadas de Xarman. */
export function broadcast(event: string, payload: unknown): void {
  const frame = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const client of clients) {
    try {
      client.write(frame);
    } catch {
      clients.delete(client);
    }
  }
}

/**
 * Pide confirmación al usuario a través de la UI y espera su respuesta.
 * Si nadie responde en `timeoutMs`, se resuelve como "timeout" (acción cancelada).
 */
export function requestPermission(
  payload: Omit<PermissionRequestPayload, "id">,
  timeoutMs = 180_000,
): Promise<PermissionReply> {
  const id = randomUUID();
  return new Promise<PermissionReply>((resolve) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      broadcast("permission-resolved", { id, reason: "timeout" });
      resolve("timeout");
    }, timeoutMs);

    pending.set(id, (decision) => {
      clearTimeout(timer);
      resolve(decision);
    });

    broadcast("permission-request", { ...payload, id });
  });
}

export function respondPermission(id: string, decision: PermissionDecision): boolean {
  const resolver = pending.get(id);
  if (!resolver) return false;
  pending.delete(id);
  resolver(decision);
  broadcast("permission-resolved", { id, reason: decision });
  return true;
}

export function closeAllEvents(): void {
  for (const [, resolver] of pending) resolver("deny");
  pending.clear();
  for (const client of clients) {
    try {
      client.end();
    } catch {
      /* ignorar */
    }
  }
  clients.clear();
}
