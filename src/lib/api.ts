import type {
  AgentEvent,
  AppSettings,
  AuditEntry,
  BassBoostStatus,
  ChatReply,
  MemoryData,
  PermissionDecision,
  PermissionRequest,
  ProviderId,
  RemoteInfo,
  SecretStatus,
  SettingsView,
  SpeakerCheck,
  SpeakerStatus,
  SpeechOut,
} from "./types";

declare global {
  interface Window {
    __XARMAN_TOKEN__?: string;
  }
}

function token(): string {
  return window.__XARMAN_TOKEN__ ?? "";
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const res = await fetch(path, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      "X-Xarman-Token": token(),
      ...(options.headers ?? {}),
    },
  });
  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  if (!res.ok) {
    const message =
      data && typeof data === "object" && "error" in data
        ? String((data as { error: unknown }).error)
        : `Error ${res.status}`;
    throw new Error(message);
  }
  return data as T;
}

/**
 * Capa única de comunicación con el backend local (Node.js en 127.0.0.1).
 * Las API keys viajan solo al backend para cifrarse con DPAPI (Windows) y nunca se devuelven.
 */
export const api = {
  getSettings: () => request<SettingsView>("/api/settings"),
  saveSettings: (settings: AppSettings) =>
    request<AppSettings>("/api/settings", {
      method: "POST",
      body: JSON.stringify(settings),
    }),
  setSecret: (provider: ProviderId, value: string) =>
    request<{ ok: true }>("/api/secret", {
      method: "POST",
      body: JSON.stringify({ provider, value }),
    }),
  removeSecret: (provider: ProviderId) =>
    request<{ ok: true }>(`/api/secret/${provider}`, { method: "DELETE" }),
  getSecretStatus: () => request<SecretStatus>("/api/secret-status"),
  chatSend: (text: string) =>
    request<ChatReply>("/api/chat", {
      method: "POST",
      body: JSON.stringify({ text }),
    }),
  cancelChat: () =>
    request<{ ok: boolean; cancelled: boolean }>("/api/chat/cancel", {
      method: "POST",
    }),
  gateClassify: (text: string) =>
    request<{ decision: "si" | "no" | "duda" }>("/api/gate/classify", {
      method: "POST",
      body: JSON.stringify({ text }),
    }),
  getBassBoost: () => request<BassBoostStatus>("/api/audio/bass"),
  setBassBoost: (enabled?: boolean) =>
    request<BassBoostStatus>("/api/audio/bass", {
      method: "POST",
      body: JSON.stringify(enabled === undefined ? { toggle: true } : { enabled }),
    }),
  newConversation: () =>
    request<{ ok: true }>("/api/conversation/new", { method: "POST" }),
  getHistory: () =>
    request<Array<{ role: string; content: string }>>("/api/history"),
  respondPermission: (id: string, decision: PermissionDecision) =>
    request<{ ok: true }>("/api/permission", {
      method: "POST",
      body: JSON.stringify({ id, decision }),
    }),
  getAuditLog: (limit = 150) =>
    request<AuditEntry[]>(`/api/audit?limit=${limit}`),
  getMemory: () => request<MemoryData>("/api/memory"),
  deleteMemoryFact: (category: string, key: string) =>
    request<MemoryData>(
      `/api/memory/${encodeURIComponent(category)}/${encodeURIComponent(key)}`,
      { method: "DELETE" },
    ),
  transcribeAudio: (audioBase64: string, mime: string) =>
    request<{ text: string }>("/api/voice/transcribe", {
      method: "POST",
      body: JSON.stringify({ audioBase64, mime }),
    }),
  synthesizeSpeech: (text: string, voice?: string) =>
    request<SpeechOut>("/api/voice/speech", {
      method: "POST",
      body: JSON.stringify(voice ? { text, voice } : { text }),
    }),
  verifySpeaker: (audioBase64: string) =>
    request<SpeakerCheck>("/api/voice/speaker/verify", {
      method: "POST",
      body: JSON.stringify({ audioBase64 }),
    }),
  enrollSpeaker: (samples: string[]) =>
    request<{ speaker: SpeakerStatus }>("/api/voice/speaker/enroll", {
      method: "POST",
      body: JSON.stringify({ samples }),
    }),
  deleteSpeaker: () =>
    request<{ speaker: SpeakerStatus }>("/api/voice/speaker", {
      method: "DELETE",
    }),
  downloadSpeakerModel: () =>
    request<{ speaker: SpeakerStatus }>("/api/voice/speaker/model", {
      method: "POST",
    }),
  getRemoteInfo: () => request<RemoteInfo>("/api/remote/info"),
  newRemoteCode: () =>
    request<RemoteInfo>("/api/remote/new-code", { method: "POST" }),
  deleteRemoteDevice: (id: string) =>
    request<RemoteInfo>(`/api/remote/devices/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  getRemoteFirewall: () => request<{ allowed: boolean }>("/api/remote/firewall"),
  allowRemoteFirewall: () =>
    request<{ ok: boolean; allowed: boolean; error?: string }>("/api/remote/firewall", {
      method: "POST",
    }),
  testGuardianAlarm: () => request<{ ok: boolean }>("/api/guardian/test", { method: "POST" }),
  pushLiveState: (payload: {
    activity: string;
    awaitingCommand: boolean;
    pendingConfirm: boolean;
    followupActive: boolean;
    handsFree: boolean;
    recording: boolean;
    wakeWord: string;
  }) =>
    request<{ ok: true }>("/api/live-state", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
};

/**
 * Único stream SSE para eventos del agente y solicitudes de permiso.
 */
export function connectEventStream(handlers: {
  onAgentEvent: (event: AgentEvent) => void;
  onPermissionRequest: (request: PermissionRequest) => void;
  onPermissionResolved?: (payload: { id: string; reason: string }) => void;
  /** Orden enviada desde el celular emparejado. */
  onRemoteCommand?: (payload: { text: string; device_name?: string; device_id?: string }) => void;
  /** Respuesta final de una orden remota (para mostrarla y hablar en el PC). */
  onRemoteReply?: (payload: {
    reply?: string;
    cancelled?: boolean;
    error?: string;
    pc_voice?: boolean;
    device_name?: string;
  }) => void;
  /** La voz del PC terminó de reproducir la respuesta remota. */
  onRemoteVoiceDone?: () => void;
  /** Alguien físico tocó el PC con el modo guardián activo. */
  onGuardianTamper?: (payload: { kind?: string; detail?: string; at?: number }) => void;
  /** Terminó la alarma del modo guardián. */
  onGuardianTamperEnd?: () => void;
  onConnectionChange?: (connected: boolean) => void;
}): () => void {
  const source = new EventSource(
    `/api/events?token=${encodeURIComponent(token())}&client=main`,
  );

  source.addEventListener("agent-event", (ev) => {
    try {
      handlers.onAgentEvent(JSON.parse((ev as MessageEvent).data));
    } catch {
      /* ignorar evento malformado */
    }
  });

  source.addEventListener("permission-request", (ev) => {
    try {
      handlers.onPermissionRequest(JSON.parse((ev as MessageEvent).data));
    } catch {
      /* ignorar evento malformado */
    }
  });

  source.addEventListener("permission-resolved", (ev) => {
    try {
      handlers.onPermissionResolved?.(
        JSON.parse((ev as MessageEvent).data) as { id: string; reason: string },
      );
    } catch {
      /* ignorar evento malformado */
    }
  });

  source.addEventListener("remote-command", (ev) => {
    try {
      handlers.onRemoteCommand?.(
        JSON.parse((ev as MessageEvent).data) as {
          text: string;
          device_name?: string;
          device_id?: string;
        },
      );
    } catch {
      /* ignorar evento malformado */
    }
  });

  source.addEventListener("remote-reply", (ev) => {
    try {
      handlers.onRemoteReply?.(
        JSON.parse((ev as MessageEvent).data) as {
          reply?: string;
          cancelled?: boolean;
          error?: string;
          pc_voice?: boolean;
          device_name?: string;
        },
      );
    } catch {
      /* ignorar evento malformado */
    }
  });

  source.addEventListener("remote-voice-done", () => {
    handlers.onRemoteVoiceDone?.();
  });

  source.addEventListener("guardian-tamper", (ev) => {
    try {
      handlers.onGuardianTamper?.(
        JSON.parse((ev as MessageEvent).data) as { kind?: string; detail?: string; at?: number },
      );
    } catch {
      handlers.onGuardianTamper?.({});
    }
  });

  source.addEventListener("guardian-tamper-end", () => {
    handlers.onGuardianTamperEnd?.();
  });

  source.onopen = () => handlers.onConnectionChange?.(true);
  source.onerror = () => handlers.onConnectionChange?.(false);

  return () => source.close();
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  return "Ocurrió un error inesperado.";
}
