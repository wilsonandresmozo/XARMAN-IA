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
  addressing_mode: "strict" | "followup" | "free";
  followup_seconds: number;
  wake_word: string;
  wake_wait_seconds: number;
  gate_model: string;
  permission_mode: "ask" | "auto_sensitive" | "autonomous";
  local_stt_model: string;
  local_tts_voice: string;
  speaker_id_enabled: boolean;
  speaker_threshold: number;
  mic_device_id: string;
  mic_device_label: string;
  mic_sensitivity: number;
  mic_echo_cancellation: boolean;
  mic_noise_suppression: boolean;
  mic_auto_gain: boolean;
  remote_enabled: boolean;
  remote_tts_pc: boolean;
  remote_tts_phone: boolean;
  remote_quiet: boolean;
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

export interface SpeakerCheck {
  available: boolean;
  matched?: boolean;
  similarity?: number;
  duration?: number;
  threshold?: number;
}

export interface RemoteDeviceInfo {
  id: string;
  name: string;
  created_at: string;
  last_seen_at: string;
}

export interface RemoteInfo {
  enabled: boolean;
  running: boolean;
  http_port: number;
  https_port: number;
  lan_ip: string | null;
  http_url: string | null;
  https_url: string | null;
  setup_url: string | null;
  ca_crt_url: string | null;
  ca_cer_url: string | null;
  pair_code: string;
  pair_expires_at: number;
  qr_data_url: string | null;
  devices: RemoteDeviceInfo[];
  errors: { http: string | null; https: string | null; tls: string | null };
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

export interface ChatReply {
  reply: string;
  provider: string;
  model: string;
  steps: number;
  cancelled?: boolean;
  voice?: string;
  pc_voice?: boolean;
}

export type Risk = "safe" | "confirm" | "danger";

export interface PermissionRequest {
  id: string;
  tool: string;
  risk: Risk;
  args: Record<string, unknown>;
  summary: string;
}

export type PermissionDecision = "allow_once" | "allow_always" | "deny";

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

export interface AgentEvent {
  kind: "status" | "tool_call" | "tool_result" | "done" | "error";
  status?: string;
  step?: number;
  max_steps?: number;
  detail?: string | null;
  id?: string;
  tool?: string;
  args_summary?: string;
  ok?: boolean;
  summary?: string;
  decision?: string;
  steps?: number;
  provider?: string;
  model?: string;
  message?: string;
  from_remote?: boolean;
  quiet?: boolean;
}

export interface SpeechOut {
  audio_base64: string;
  mime: string;
}

export interface BassBoostStatus {
  installed: boolean;
  available: boolean;
  enabled: boolean;
  config_dir: string | null;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  ts: number;
  meta?: string;
  error?: boolean;
}

export interface ToolActivity {
  id: string;
  tool: string;
  argsSummary: string;
  status: "running" | "ok" | "error" | "denied";
  summary?: string;
  decision?: string;
}

export interface MemoryData {
  facts: Record<string, Record<string, string>>;
}

export type ActivityState =
  | "idle"
  | "listening"
  | "thinking"
  | "acting"
  | "speaking"
  | "error";
