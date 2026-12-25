import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export type ProviderId = "openai" | "opencode_go" | "opencode" | "custom";

export interface AppSettings {
  provider: ProviderId;
  model: string;
  custom_base_url: string;
  voice_enabled: boolean;
  voice_name: string;
  stt_model: string;
  tts_model: string;
  max_steps: number;
  opencode_command: string;
  custom_instructions: string;
  /// Modo de activación en manos libres: strict | followup | free
  addressing_mode: string;
  /// Segundos de ventana de conversación tras cada respuesta (modo followup)
  followup_seconds: number;
  /// Palabra de activación (por defecto "Xarman")
  wake_word: string;
  /// Segundos que espera en silencio tras "Xarman" (o una frase incompleta) antes de responder
  wake_wait_seconds: number;
  /// Modelo opcional para el clasificador de "¿me habla a mí?" (vacío = automático)
  gate_model: string;
  /// Política de permisos: ask | auto_sensitive | autonomous
  permission_mode: string;
  /// Modelo local de Whisper para dictado sin OpenAI: tiny | base | small | medium
  local_stt_model: string;
  /// Voz local para hablar sin OpenAI: es_MX-ald-medium (Piper) | windows (SAPI)
  local_tts_voice: string;
  /// Verificación de voz: solo obedecer al dueño registrado (huella de voz local)
  speaker_id_enabled: boolean;
  /// Similitud mínima (0.35–0.85) para considerar que la voz es la del dueño
  speaker_threshold: number;
  /// Micrófono elegido (vacío = automático, sigue el predeterminado de Windows)
  mic_device_id: string;
  /// Etiqueta del micrófono elegido (respaldo si cambia el id interno de Edge)
  mic_device_label: string;
  /// Sensibilidad del detector de voz: 1 (baja) a 10 (alta); 5 = equilibrada
  mic_sensitivity: number;
  /// Procesamiento de audio del navegador
  mic_echo_cancellation: boolean;
  mic_noise_suppression: boolean;
  mic_auto_gain: boolean;
  /// Control remoto desde el celular en la red local (PWA con HTTPS propio)
  remote_enabled: boolean;
  /// Responder con voz en los altavoces del PC cuando la orden viene del celular
  remote_tts_pc: boolean;
  /// Responder también con voz en el celular cuando la orden viene del celular
  remote_tts_phone: boolean;
  /// Modo discreto para el celular (reunión): respuestas muy cortas y sin narrar herramientas
  remote_quiet: boolean;
  /// Modo guardián anti-tamper: alarma si alguien físico mueve ratón/teclado
  guardian_enabled: boolean;
}

export interface SpeakerStatus {
  enrolled: boolean;
  model_ready: boolean;
  samples: number;
  updated_at: string;
  threshold: number;
  enabled: boolean;
}

export interface ProviderPreset {
  id: ProviderId;
  label: string;
  base_url: string;
  default_model: string;
  suggested_models: string[];
  secret_name: string;
  notes: string;
}

export interface SecretStatus {
  openai: boolean;
  opencode_go: boolean;
  opencode: boolean;
  custom: boolean;
}

export interface SettingsView {
  settings: AppSettings;
  secrets: SecretStatus;
  providers: ProviderPreset[];
  app_version: string;
  speaker: SpeakerStatus;
}

export interface MemoryData {
  facts: Record<string, Record<string, string>>;
}

export const APP_VERSION = "0.1.0";
export const MEMORY_CATEGORIES = [
  "identity",
  "preferences",
  "projects",
  "relationships",
  "wishes",
  "notes",
];
const MAX_FACTS = 60;
const MAX_VALUE_LEN = 300;

export function defaultSettings(): AppSettings {
  return {
    provider: "openai",
    model: "gpt-4.1",
    custom_base_url: "",
    voice_enabled: true,
    voice_name: "onyx",
    stt_model: "gpt-4o-mini-transcribe",
    tts_model: "gpt-4o-mini-tts",
    max_steps: 12,
    opencode_command: "opencode",
    custom_instructions: "",
    addressing_mode: "followup",
    followup_seconds: 25,
    wake_word: "Xarman",
    wake_wait_seconds: 8,
    gate_model: "",
    permission_mode: "autonomous",
    local_stt_model: "base",
    local_tts_voice: "es-MX-JorgeNeural",
    speaker_id_enabled: false,
    speaker_threshold: 0.55,
    mic_device_id: "",
    mic_device_label: "",
    mic_sensitivity: 5,
    mic_echo_cancellation: true,
    mic_noise_suppression: true,
    mic_auto_gain: true,
    remote_enabled: false,
    remote_tts_pc: true,
    remote_tts_phone: false,
    remote_quiet: true,
    guardian_enabled: false,
  };
}

export function normalizeSettings(input: Partial<AppSettings> | null | undefined): AppSettings {
  const base = defaultSettings();
  const src = input ?? {};
  const provider = String(src.provider ?? base.provider).trim().toLowerCase();
  const safeProvider: ProviderId =
    provider === "opencode" ||
    provider === "opencode_go" ||
    provider === "custom" ||
    provider === "openai"
      ? provider
      : "openai";
  const maxStepsRaw = Number(src.max_steps ?? base.max_steps);
  const maxSteps = Number.isFinite(maxStepsRaw)
    ? Math.min(25, Math.max(1, Math.round(maxStepsRaw)))
    : base.max_steps;
  const modeRaw = String(src.addressing_mode ?? base.addressing_mode).trim().toLowerCase();
  const addressingMode =
    modeRaw === "strict" || modeRaw === "free" ? modeRaw : "followup";
  const permissionRaw = String(src.permission_mode ?? base.permission_mode).trim().toLowerCase();
  const permissionMode =
    permissionRaw === "ask" || permissionRaw === "auto_sensitive"
      ? permissionRaw
      : "autonomous";
  const followupRaw = Number(src.followup_seconds ?? base.followup_seconds);
  const followupSeconds = Number.isFinite(followupRaw)
    ? Math.min(120, Math.max(5, Math.round(followupRaw)))
    : base.followup_seconds;
  const wakeWaitRaw = Number(src.wake_wait_seconds ?? base.wake_wait_seconds);
  const wakeWaitSeconds = Number.isFinite(wakeWaitRaw)
    ? Math.min(30, Math.max(2, Math.round(wakeWaitRaw)))
    : base.wake_wait_seconds;
  const thresholdRaw = Number(src.speaker_threshold ?? base.speaker_threshold);
  const speakerThreshold = Number.isFinite(thresholdRaw)
    ? Math.min(0.85, Math.max(0.35, Math.round(thresholdRaw * 100) / 100))
    : base.speaker_threshold;
  const micSensRaw = Number(src.mic_sensitivity ?? base.mic_sensitivity);
  const micSensitivity = Number.isFinite(micSensRaw)
    ? Math.min(10, Math.max(1, Math.round(micSensRaw)))
    : base.mic_sensitivity;
  return {
    provider: safeProvider,
    model: String(src.model ?? base.model).trim().slice(0, 120),
    custom_base_url: String(src.custom_base_url ?? base.custom_base_url)
      .trim()
      .replace(/\/+$/, "")
      .slice(0, 300),
    voice_enabled: src.voice_enabled !== false,
    voice_name: (String(src.voice_name ?? base.voice_name).trim().toLowerCase() || "onyx").slice(0, 40),
    stt_model: (String(src.stt_model ?? base.stt_model).trim() || base.stt_model).slice(0, 80),
    tts_model: (String(src.tts_model ?? base.tts_model).trim() || base.tts_model).slice(0, 80),
    max_steps: maxSteps,
    opencode_command: (String(src.opencode_command ?? base.opencode_command).trim() || "opencode").slice(0, 120),
    custom_instructions: String(src.custom_instructions ?? base.custom_instructions).trim().slice(0, 2000),
    addressing_mode: addressingMode,
    followup_seconds: followupSeconds,
    wake_word: (String(src.wake_word ?? base.wake_word).trim() || "Xarman").slice(0, 30),
    wake_wait_seconds: wakeWaitSeconds,
    gate_model: String(src.gate_model ?? base.gate_model).trim().slice(0, 80),
    permission_mode: permissionMode,
    local_stt_model: (String(src.local_stt_model ?? base.local_stt_model).trim().toLowerCase() || "base").slice(0, 30),
    local_tts_voice: (String(src.local_tts_voice ?? base.local_tts_voice).trim() || "es-MX-JorgeNeural").slice(0, 60),
    speaker_id_enabled: src.speaker_id_enabled === true,
    speaker_threshold: speakerThreshold,
    mic_device_id: String(src.mic_device_id ?? "").trim().slice(0, 200),
    mic_device_label: String(src.mic_device_label ?? "").trim().slice(0, 200),
    mic_sensitivity: micSensitivity,
    mic_echo_cancellation: src.mic_echo_cancellation !== false,
    mic_noise_suppression: src.mic_noise_suppression !== false,
    mic_auto_gain: src.mic_auto_gain !== false,
    remote_enabled: src.remote_enabled === true,
    remote_tts_pc: src.remote_tts_pc !== false,
    // Migración: antes existía solo la voz en el celular (activada por defecto).
    // Al actualizar, las respuestas remotas pasan a escucharse en el PC salvo que
    // el usuario elija explícitamente la voz del celular.
    remote_tts_phone:
      src.remote_tts_pc === undefined
        ? false
        : src.remote_tts_phone === true,
    remote_quiet: src.remote_quiet !== false,
    guardian_enabled: src.guardian_enabled === true,
  };
}

export function providerPresets(): ProviderPreset[] {
  return [
    {
      id: "openai",
      label: "OpenAI",
      base_url: "https://api.openai.com/v1",
      default_model: "gpt-4.1",
      suggested_models: ["gpt-4.1", "gpt-4.1-mini", "gpt-4o", "gpt-4o-mini", "o4-mini"],
      secret_name: "openai_api_key",
      notes:
        "Chat con GPT y voz premium (STT/TTS) opcional. Sin clave de OpenAI, XARMAN usa la voz local de Windows/Edge.",
    },
    {
      id: "opencode_go",
      label: "OpenCode Go",
      base_url: "https://opencode.ai/inference/go/v1",
      default_model: "deepseek-v4.1-flash-fast",
      suggested_models: [
        "deepseek-v4.1-flash-fast",
        "deepseek-v4.1-flash",
        "deepseek-v4-pro",
        "kimi-k3",
        "claude-haiku-5-5",
        "glm-5.4",
        "minimax-m4",
        "qwen3.8-max",
        "gemini-4-argon",
        "gpt-6-luna",
        "grok-4.7",
      ],
      secret_name: "opencode_api_key",
      notes:
        "Tu suscripción mensual OpenCode Go. Usa la misma clave oc_sk_ de OpenCode y consume tu límite Go (DeepSeek, Kimi, Claude, GLM…).",
    },
    {
      id: "opencode",
      label: "OpenCode Zen",
      base_url: "https://opencode.ai/zen/v1",
      default_model: "deepseek-v4.1-flash-free",
      suggested_models: [
        "deepseek-v4.1-flash-free",
        "muse-ember-1.1-free",
        "big-pickle",
        "flint-v1.1-free",
        "nemotron-3.5-super-vl-free",
      ],
      secret_name: "opencode_api_key",
      notes:
        "Modelos gratuitos (con límite de uso) y modelos de pago con el saldo de OpenCode. Misma clave oc_sk_ que Go.",
    },
    {
      id: "custom",
      label: "Otro (compatible OpenAI)",
      base_url: "",
      default_model: "",
      suggested_models: [],
      secret_name: "custom_api_key",
      notes:
        "Cualquier endpoint /chat/completions compatible con OpenAI (Ollama, LM Studio, OpenRouter, etc.).",
    },
  ];
}

export function keyNameFor(provider: string): string | null {
  switch (provider) {
    case "openai":
      return "openai_api_key";
    case "opencode_go":
    case "opencode":
      return "opencode_api_key";
    case "custom":
      return "custom_api_key";
    default:
      return null;
  }
}

export function defaultDataDir(): string {
  if (process.env.XARMAN_DATA_DIR) return process.env.XARMAN_DATA_DIR;
  const appData = process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
  return path.join(appData, "Xarman");
}

// ---------------------------------------------------------------------------
// Secretos cifrados con DPAPI de Windows (CurrentUser).
// Se guardan como blob cifrado en secrets.dat; nunca en texto plano ni en git.
// ---------------------------------------------------------------------------

function dpapiProtect(plain: string): string {
  const script =
    "$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security; " +
    "$raw=[Console]::In.ReadToEnd(); " +
    "$b=[Text.Encoding]::UTF8.GetBytes($raw); " +
    "$e=[Security.Cryptography.ProtectedData]::Protect($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser); " +
    "[Console]::Out.Write([Convert]::ToBase64String($e))";
  return execFileSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], {
    input: plain,
    encoding: "utf8",
    windowsHide: true,
    timeout: 20000,
  }).trim();
}

function dpapiUnprotect(encryptedBase64: string): string {
  const script =
    "$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security; " +
    "$raw=[Console]::In.ReadToEnd().Trim(); " +
    "$e=[Convert]::FromBase64String($raw); " +
    "$b=[Security.Cryptography.ProtectedData]::Unprotect($e,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser); " +
    "[Console]::OutputEncoding=[Text.Encoding]::UTF8; " +
    "[Console]::Out.Write([Text.Encoding]::UTF8.GetString($b))";
  return execFileSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], {
    input: encryptedBase64,
    encoding: "utf8",
    windowsHide: true,
    timeout: 20000,
  }).trim();
}

export class SecretStore {
  private readonly file: string;
  private readonly cache = new Map<string, string>();

  constructor(dataDir: string) {
    this.file = path.join(dataDir, "secrets.dat");
  }

  private readRaw(): Record<string, string> {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, "utf8"));
      if (parsed && typeof parsed === "object") return parsed as Record<string, string>;
    } catch {
      /* archivo inexistente o corrupto */
    }
    return {};
  }

  private writeRaw(data: Record<string, string>): void {
    fs.writeFileSync(this.file, JSON.stringify(data, null, 2), { encoding: "utf8", mode: 0o600 });
  }

  get(account: string): string | null {
    const cached = this.cache.get(account);
    if (cached !== undefined) return cached || null;
    const raw = this.readRaw()[account];
    if (!raw) return null;
    try {
      const plain = dpapiUnprotect(raw);
      this.cache.set(account, plain);
      return plain || null;
    } catch {
      return null;
    }
  }

  set(account: string, value: string): void {
    const raw = this.readRaw();
    raw[account] = dpapiProtect(value);
    this.writeRaw(raw);
    this.cache.set(account, value);
  }

  delete(account: string): void {
    const raw = this.readRaw();
    if (account in raw) {
      delete raw[account];
      this.writeRaw(raw);
    }
    this.cache.delete(account);
  }

  status(): SecretStatus {
    const opencode = Boolean(this.get("opencode_api_key"));
    return {
      openai: Boolean(this.get("openai_api_key")),
      opencode_go: opencode,
      opencode,
      custom: Boolean(this.get("custom_api_key")),
    };
  }
}

// ---------------------------------------------------------------------------
// Almacén local: ajustes, historial, memoria y auditoría (JSON / JSONL)
// ---------------------------------------------------------------------------

export interface AuditEntry {
  ts: string;
  tool: string;
  args: string;
  risk: string;
  decision: string;
  ok: boolean;
  output: string;
  duration_ms: number;
}

export class Store {
  readonly dataDir: string;
  readonly secrets: SecretStore;
  /** Identificador estable por ejecución para la cabecera x-opencode-session de OpenCode Go. */
  readonly sessionId: string = randomUUID();
  settings: AppSettings;
  history: unknown[];
  memory: MemoryData;

  constructor(dataDir: string = defaultDataDir()) {
    this.dataDir = dataDir;
    fs.mkdirSync(dataDir, { recursive: true });
    this.secrets = new SecretStore(dataDir);
    this.settings = this.loadSettings();
    const historyRaw = this.loadJson(path.join(dataDir, "history.json"), []);
    this.history = Array.isArray(historyRaw) ? (historyRaw as unknown[]) : [];
    this.memory = this.loadMemory();
  }

  private loadJson(file: string, fallback: unknown): unknown {
    try {
      return JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      return fallback;
    }
  }

  private loadSettings(): AppSettings {
    const raw = this.loadJson(path.join(this.dataDir, "settings.json"), null);
    return normalizeSettings(raw as Partial<AppSettings> | null);
  }

  private loadMemory(): MemoryData {
    const raw = this.loadJson(path.join(this.dataDir, "memory.json"), null) as MemoryData | null;
    if (raw && typeof raw === "object" && raw.facts && typeof raw.facts === "object") {
      return { facts: raw.facts };
    }
    return { facts: {} };
  }

  saveSettings(): void {
    fs.writeFileSync(
      path.join(this.dataDir, "settings.json"),
      JSON.stringify(this.settings, null, 2),
      "utf8",
    );
  }

  saveHistory(): void {
    fs.writeFileSync(
      path.join(this.dataDir, "history.json"),
      JSON.stringify(this.history),
      "utf8",
    );
  }

  saveMemory(): void {
    fs.writeFileSync(
      path.join(this.dataDir, "memory.json"),
      JSON.stringify(this.memory, null, 2),
      "utf8",
    );
  }

  auditPath(): string {
    return path.join(this.dataDir, "audit.jsonl");
  }

  appendAudit(entry: AuditEntry): void {
    try {
      fs.appendFileSync(this.auditPath(), JSON.stringify(entry) + "\n", "utf8");
    } catch {
      /* no interrumpir la tarea por un fallo de auditoría */
    }
  }

  readAudit(limit = 150): AuditEntry[] {
    try {
      const lines = fs.readFileSync(this.auditPath(), "utf8").split(/\r?\n/).filter(Boolean);
      const entries: AuditEntry[] = [];
      for (const line of lines) {
        try {
          entries.push(JSON.parse(line) as AuditEntry);
        } catch {
          /* ignorar línea corrupta */
        }
      }
      return entries.slice(-Math.min(500, Math.max(1, limit))).reverse();
    } catch {
      return [];
    }
  }

  countFacts(): number {
    return Object.values(this.memory.facts).reduce((acc, group) => acc + Object.keys(group).length, 0);
  }

  rememberFact(category: string, key: string, value: string): boolean {
    const cat = MEMORY_CATEGORIES.includes(category) ? category : "notes";
    const cleanKey = String(key)
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 48);
    const cleanValue = String(value).trim().slice(0, MAX_VALUE_LEN);
    if (!cleanKey || !cleanValue) return false;
    const group = (this.memory.facts[cat] ??= {});
    if (!(cleanKey in group) && this.countFacts() >= MAX_FACTS) return false;
    group[cleanKey] = cleanValue;
    this.saveMemory();
    return true;
  }

  removeFact(category: string, key: string): boolean {
    const group = this.memory.facts[category];
    if (!group) return false;
    const removed = delete group[key];
    if (Object.keys(group).length === 0) delete this.memory.facts[category];
    if (removed) this.saveMemory();
    return removed;
  }

  formatMemoryForPrompt(): string {
    const lines: string[] = [];
    for (const [category, group] of Object.entries(this.memory.facts)) {
      for (const [key, value] of Object.entries(group)) {
        lines.push(`- [${category}] ${key}: ${value}`);
      }
    }
    if (lines.length === 0) return "";
    return "Hechos recordados sobre el usuario (úsalos solo si son relevantes):\n" + lines.join("\n");
  }
}
