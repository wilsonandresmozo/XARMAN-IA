import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { SpeakerStatus, Store } from "./state";

/**
 * Identificación local de voz (huella de voz):
 *  - Modelo 3D-Speaker CAM++ zh-en 16k (192 dimensiones) en formato ONNX (27 MB).
 *  - Se ejecuta 100% en el PC con onnxruntime (Python del entorno de voz local).
 *  - Al registrar la voz se guarda el centroide normalizado de las muestras en
 *    %APPDATA%\Xarman\voiceprint.json (o en el directorio de datos de XARMAN).
 */

export const SPEAKER_MODEL_FILENAME = "campplus_zh_en.onnx";
export const SPEAKER_MODEL_URL =
  "https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx";

const DEFAULT_THRESHOLD = 0.55;

export interface SpeakerCheck {
  available: boolean;
  matched?: boolean;
  similarity?: number;
  duration?: number;
  threshold?: number;
}

interface VoiceprintData {
  version: 1;
  model: string;
  embedding: number[];
  samples: number;
  consistency: number;
  created_at: string;
}

interface EmbedResult {
  embedding: number[];
  duration: number;
}

function appDataDir(): string {
  return process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
}

function voiceVenvPython(): string {
  const appData = process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
  return path.join(appData, "Xarman", "voice-venv", "Scripts", "python.exe");
}

function speakerScriptPath(): string {
  return path.resolve(__dirname, "..", "scripts", "speaker_id.py");
}

export function speakerModelPath(): string {
  if (process.env.XARMAN_SPEAKER_MODEL) return process.env.XARMAN_SPEAKER_MODEL;
  return path.join(appDataDir(), "Xarman", "models", "speaker", SPEAKER_MODEL_FILENAME);
}

export function speakerModelReady(): boolean {
  try {
    return fs.statSync(speakerModelPath()).size > 5_000_000;
  } catch {
    return false;
  }
}

function voiceprintPath(store: Store): string {
  return path.join(store.dataDir, "voiceprint.json");
}

function loadVoiceprint(store: Store): VoiceprintData | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(voiceprintPath(store), "utf8")) as Partial<VoiceprintData>;
    if (
      parsed &&
      Array.isArray(parsed.embedding) &&
      parsed.embedding.length > 0 &&
      parsed.embedding.every((v) => typeof v === "number" && Number.isFinite(v))
    ) {
      return {
        version: 1,
        model: String(parsed.model ?? "campplus_zh_en"),
        embedding: parsed.embedding as number[],
        samples: Number(parsed.samples ?? 0),
        consistency: Number(parsed.consistency ?? 0),
        created_at: String(parsed.created_at ?? ""),
      };
    }
  } catch {
    /* archivo inexistente o corrupto */
  }
  return null;
}

function normalize(vec: number[]): number[] {
  let norm = 0;
  for (const v of vec) norm += v * v;
  norm = Math.sqrt(norm);
  if (!Number.isFinite(norm) || norm <= 1e-9) throw new Error("Huella de voz inválida.");
  return vec.map((v) => v / norm);
}

function dot(a: number[], b: number[]): number {
  const n = Math.min(a.length, b.length);
  let sum = 0;
  for (let i = 0; i < n; i++) sum += a[i] * b[i];
  return sum;
}

// ---------------------------------------------------------------------------
// Descarga del modelo ONNX (se hace una sola vez)
// ---------------------------------------------------------------------------

let modelDownload: Promise<void> | null = null;

export async function ensureSpeakerModel(): Promise<void> {
  if (speakerModelReady()) return;
  if (!modelDownload) {
    modelDownload = downloadSpeakerModel().finally(() => {
      modelDownload = null;
    });
  }
  return modelDownload;
}

async function downloadSpeakerModel(): Promise<void> {
  const target = speakerModelPath();
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = `${target}.${randomUUID()}.part`;
  try {
    const res = await fetch(SPEAKER_MODEL_URL, {
      redirect: "follow",
      signal: AbortSignal.timeout(300_000),
    });
    if (!res.ok) {
      throw new Error(`No se pudo descargar el modelo de voz (${res.status}).`);
    }
    const buffer = Buffer.from(await res.arrayBuffer());
    if (buffer.length < 5_000_000) {
      throw new Error("El modelo de voz descargado está incompleto.");
    }
    fs.writeFileSync(tmp, buffer);
    fs.renameSync(tmp, target);
  } catch (error) {
    try {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    } catch {
      /* ignorar */
    }
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(
      `No se pudo descargar el modelo de identificación de voz: ${message}. Comprueba tu conexión a internet.`,
    );
  }
}

// ---------------------------------------------------------------------------
// Trabajador persistente de Python (JSON-lines por stdin/stdout)
// ---------------------------------------------------------------------------

interface SpeakerPending {
  resolve: (result: EmbedResult) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

interface SpeakerWorkerResponse {
  id?: string;
  ok?: boolean;
  error?: string;
  embedding?: number[];
  duration?: number;
}

class LocalSpeakerWorker {
  private child: ChildProcessWithoutNullStreams | null = null;
  private buffer = "";
  private readonly pending = new Map<string, SpeakerPending>();

  private failAll(error: Error): void {
    for (const [, item] of this.pending) {
      clearTimeout(item.timer);
      item.reject(error);
    }
    this.pending.clear();
  }

  private handleData(chunk: string): void {
    this.buffer += chunk;
    let newline = this.buffer.indexOf("\n");
    while (newline >= 0) {
      const line = this.buffer.slice(0, newline).trim();
      this.buffer = this.buffer.slice(newline + 1);
      newline = this.buffer.indexOf("\n");
      if (!line) continue;
      let message: SpeakerWorkerResponse;
      try {
        message = JSON.parse(line) as SpeakerWorkerResponse;
      } catch {
        continue;
      }
      const key = String(message.id ?? "");
      const item = this.pending.get(key);
      if (!item) continue;
      this.pending.delete(key);
      clearTimeout(item.timer);
      if (message.error) {
        item.reject(new Error(`Identificación de voz: ${message.error}`));
      } else if (Array.isArray(message.embedding)) {
        item.resolve({
          embedding: message.embedding as number[],
          duration: Number(message.duration ?? 0),
        });
      } else if (message.ok) {
        // Respuesta de warmup (sin embedding)
        item.resolve({ embedding: [], duration: 0 });
      } else {
        item.reject(new Error("Identificación de voz: respuesta inválida"));
      }
    }
  }

  private ensureChild(): void {
    if (this.child && this.child.exitCode === null && !this.child.killed) return;
    const python = voiceVenvPython();
    const script = speakerScriptPath();
    const model = speakerModelPath();
    if (!fs.existsSync(python)) {
      throw new Error(
        "El entorno de voz local no está instalado. Ejecuta Instalar.bat o scripts\\instalar-voz-local.ps1.",
      );
    }
    if (!fs.existsSync(script)) {
      throw new Error("No se encontró el script de identificación de voz (scripts\\speaker_id.py).");
    }
    if (!fs.existsSync(model)) {
      throw new Error("El modelo de identificación de voz no está descargado.");
    }
    const child = spawn(python, [script, "--worker", "--model", model], {
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
      env: {
        ...process.env,
        PYTHONIOENCODING: "utf-8",
      },
    });
    this.child = child;
    this.buffer = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => this.handleData(chunk));
    child.stderr.on("data", () => {
      /* advertencias de Python/onnxruntime: ignorar */
    });
    child.on("error", (error) => {
      if (this.child === child) this.child = null;
      this.failAll(new Error(`No se pudo iniciar la identificación de voz: ${error.message}`));
    });
    child.on("exit", () => {
      if (this.child === child) this.child = null;
      this.failAll(new Error("La identificación de voz se cerró inesperadamente."));
    });
  }

  private request(
    payload: Record<string, unknown>,
    timeoutMs: number,
  ): Promise<EmbedResult | null> {
    this.ensureChild();
    const child = this.child;
    if (!child) return Promise.reject(new Error("La identificación de voz no está disponible."));
    const id = randomUUID();
    return new Promise<EmbedResult | null>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("La identificación de voz tardó demasiado."));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (result) => resolve(payload.action === "warmup" ? null : result),
        reject,
        timer,
      });
      try {
        child.stdin.write(`${JSON.stringify({ id, ...payload })}\n`);
      } catch (error) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(
          new Error(
            `No se pudo enviar el audio a la identificación de voz: ${error instanceof Error ? error.message : String(error)}`,
          ),
        );
      }
    });
  }

  async embed(wavPath: string): Promise<EmbedResult> {
    const result = await this.request({ action: "embed", wav: wavPath }, 30_000);
    if (!result || result.embedding.length === 0) {
      throw new Error("La identificación de voz no devolvió resultado.");
    }
    return result;
  }

  async warmup(): Promise<void> {
    await this.request({ action: "warmup" }, 60_000);
  }

  dispose(): void {
    this.failAll(new Error("Identificación de voz detenida."));
    try {
      this.child?.kill();
    } catch {
      /* ignorar */
    }
    this.child = null;
  }
}

export const localSpeaker = new LocalSpeakerWorker();
process.once("exit", () => localSpeaker.dispose());

async function embedWavBase64(rawBase64: string): Promise<EmbedResult> {
  const raw = (rawBase64.includes(",") ? rawBase64.split(",").pop() : rawBase64)?.trim() ?? "";
  if (!raw) throw new Error("No se recibió audio de voz.");
  if (raw.length > 24_000_000) throw new Error("El audio es demasiado largo.");
  let bytes: Buffer;
  try {
    bytes = Buffer.from(raw, "base64");
  } catch {
    throw new Error("El audio recibido no tiene un formato válido.");
  }
  if (bytes.length < 100) throw new Error("El audio recibido está vacío.");
  await ensureSpeakerModel();
  const wavPath = path.join(os.tmpdir(), `xarman-spk-${randomUUID()}.wav`);
  fs.writeFileSync(wavPath, bytes);
  try {
    return await localSpeaker.embed(wavPath);
  } finally {
    try {
      fs.unlinkSync(wavPath);
    } catch {
      /* ignorar */
    }
  }
}

// ---------------------------------------------------------------------------
// API pública
// ---------------------------------------------------------------------------

export function speakerThreshold(store: Store): number {
  const raw = Number(store.settings.speaker_threshold);
  if (!Number.isFinite(raw)) return DEFAULT_THRESHOLD;
  return Math.min(0.85, Math.max(0.35, raw));
}

export function speakerStatus(store: Store): SpeakerStatus {
  const vp = loadVoiceprint(store);
  return {
    enrolled: Boolean(vp),
    model_ready: speakerModelReady(),
    samples: vp?.samples ?? 0,
    updated_at: vp?.created_at ?? "",
    threshold: speakerThreshold(store),
    enabled: Boolean(store.settings.speaker_id_enabled),
  };
}

/** Precarga el modelo de voz si ya hay una huella registrada y la verificación está activa. */
export function warmupSpeaker(store: Store): void {
  if (!store.settings.speaker_id_enabled) return;
  if (!speakerModelReady() || !loadVoiceprint(store)) return;
  if (!fs.existsSync(voiceVenvPython())) return;
  localSpeaker.warmup().catch(() => {
    /* se reintentará en la primera verificación */
  });
}

/** Registra la huella de voz a partir de varias muestras (WAV base64) y activa la verificación. */
export async function enrollSpeaker(store: Store, samples: string[]): Promise<SpeakerStatus> {
  const list = Array.isArray(samples)
    ? samples.filter((s) => typeof s === "string" && s.trim().length > 0).slice(0, 5)
    : [];
  if (list.length === 0) throw new Error("No se recibieron muestras de voz.");
  await ensureSpeakerModel();
  const embeddings: number[][] = [];
  for (const raw of list) {
    const { embedding, duration } = await embedWavBase64(raw);
    if (duration < 0.5) {
      throw new Error("Una muestra es demasiado corta. Habla al menos un segundo en cada una.");
    }
    embeddings.push(embedding);
  }
  let consistency = 1;
  if (embeddings.length > 1) {
    let sum = 0;
    let pairs = 0;
    for (let i = 0; i < embeddings.length; i++) {
      for (let j = i + 1; j < embeddings.length; j++) {
        sum += dot(embeddings[i], embeddings[j]);
        pairs++;
      }
    }
    consistency = pairs > 0 ? sum / pairs : 1;
    if (consistency < 0.55) {
      throw new Error(
        "Las muestras no parecen de la misma voz o hay demasiado ruido de fondo. Grábalas de nuevo hablando claro y cerca del micrófono, sin TV ni otras voces.",
      );
    }
  }
  const dim = embeddings[0].length;
  const mean = new Array<number>(dim).fill(0);
  for (const emb of embeddings) {
    if (emb.length !== dim) throw new Error("Las muestras no son compatibles con el modelo de voz.");
    for (let i = 0; i < dim; i++) mean[i] += emb[i];
  }
  const centroid = normalize(mean);
  const data: VoiceprintData = {
    version: 1,
    model: "campplus_zh_en",
    embedding: centroid.map((v) => Math.round(v * 1e6) / 1e6),
    samples: embeddings.length,
    consistency: Math.round(consistency * 1000) / 1000,
    created_at: new Date().toISOString(),
  };
  fs.writeFileSync(voiceprintPath(store), JSON.stringify(data), "utf8");
  store.settings.speaker_id_enabled = true;
  store.saveSettings();
  return speakerStatus(store);
}

/** Verifica si el audio pertenece a la voz registrada del usuario. */
export async function verifySpeaker(store: Store, rawBase64: string): Promise<SpeakerCheck> {
  const vp = loadVoiceprint(store);
  if (!store.settings.speaker_id_enabled || !vp || !speakerModelReady()) {
    return { available: false };
  }
  const { embedding, duration } = await embedWavBase64(rawBase64);
  const similarity = dot(vp.embedding, embedding);
  const threshold = speakerThreshold(store);
  return {
    available: true,
    matched: similarity >= threshold,
    similarity: Math.round(similarity * 1000) / 1000,
    duration: Math.round(duration * 100) / 100,
    threshold,
  };
}

/** Borra la huella de voz y desactiva la verificación. */
export function deleteVoiceprint(store: Store): SpeakerStatus {
  try {
    if (fs.existsSync(voiceprintPath(store))) fs.unlinkSync(voiceprintPath(store));
  } catch {
    /* ignorar */
  }
  store.settings.speaker_id_enabled = false;
  store.saveSettings();
  return speakerStatus(store);
}
