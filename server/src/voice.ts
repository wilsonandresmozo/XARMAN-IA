import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { extractError, OPENAI_BASE_URL, providerFetch } from "./llm";
import type { Store } from "./state";

export interface SpeechOut {
  audio_base64: string;
  mime: string;
}

function openaiKey(store: Store): string | null {
  return store.secrets.get("openai_api_key");
}

function filenameForMime(mime: string): string {
  if (mime.includes("wav")) return "audio.wav";
  if (mime.includes("mpeg") || mime.includes("mp3")) return "audio.mp3";
  if (mime.includes("mp4") || mime.includes("m4a")) return "audio.m4a";
  if (mime.includes("ogg")) return "audio.ogg";
  return "audio.webm";
}

/**
 * Transcribe audio (base64) a texto.
 * - Si hay clave de OpenAI: usa la API de transcripción de OpenAI.
 * - Si no hay clave: usa Whisper local (faster-whisper) sobre audio WAV.
 */
export async function transcribeAudio(
  store: Store,
  audioBase64: string,
  mime: string,
): Promise<string> {
  const raw = (audioBase64.includes(",") ? audioBase64.split(",").pop() : audioBase64)?.trim() ?? "";
  if (!raw) throw new Error("No se recibió audio para transcribir.");
  if (raw.length > 30_000_000) throw new Error("El audio es demasiado largo.");

  const apiKey = openaiKey(store);
  if (apiKey) {
    return transcribeWithOpenAI(store, apiKey, raw, mime);
  }
  return transcribeLocal(store, raw);
}

async function transcribeWithOpenAI(
  store: Store,
  apiKey: string,
  raw: string,
  mime: string,
): Promise<string> {
  let bytes: Buffer;
  try {
    bytes = Buffer.from(raw, "base64");
  } catch {
    throw new Error("El audio recibido no tiene un formato válido.");
  }
  if (bytes.length === 0) throw new Error("El audio recibido está vacío.");

  const cleanMime = mime.startsWith("audio/")
    ? mime.split(";")[0].trim()
    : "audio/webm";
  const safeMime = /^audio\/[a-z0-9.+-]+$/i.test(cleanMime) ? cleanMime : "audio/webm";

  const form = new FormData();
  const audioBuffer = bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  ) as ArrayBuffer;
  form.append("file", new Blob([audioBuffer], { type: safeMime }), filenameForMime(safeMime));
  form.append("model", store.settings.stt_model || "gpt-4o-mini-transcribe");
  form.append("language", "es");

  const res = await providerFetch(
    `${OPENAI_BASE_URL}/audio/transcriptions`,
    {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}` },
      body: form,
    },
    90_000,
  );

  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Error de transcripción (${res.status}): ${extractError(text)}`);
  }
  let data: { text?: string };
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("Respuesta de transcripción inválida.");
  }
  const transcript = (data.text ?? "").trim();
  if (!transcript) throw new Error("No se pudo entender el audio (transcripción vacía).");
  return transcript;
}

function voiceVenvPython(): string {
  const appData = process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
  return path.join(appData, "Xarman", "voice-venv", "Scripts", "python.exe");
}

function localScriptPath(): string {
  return path.resolve(__dirname, "..", "scripts", "stt_local.py");
}

interface PendingTranscription {
  resolve: (text: string) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

interface WorkerResponse {
  id?: string;
  text?: string;
  error?: string;
}

/**
 * Trabajador persistente de Whisper (Python): carga el modelo una sola vez y
 * responde por stdin/stdout en formato JSON-lines. Evita pagar ~2-3 s de arranque
 * y carga del modelo en cada frase.
 */
class LocalWhisperWorker {
  private child: ChildProcessWithoutNullStreams | null = null;
  private buffer = "";
  private readonly pending = new Map<string, PendingTranscription>();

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
      let message: WorkerResponse;
      try {
        message = JSON.parse(line) as WorkerResponse;
      } catch {
        continue;
      }
      const key = String(message.id ?? "");
      const item = this.pending.get(key);
      if (!item) continue;
      this.pending.delete(key);
      clearTimeout(item.timer);
      if (message.error) {
        item.reject(new Error(`Error del dictado local: ${message.error}`));
      } else {
        item.resolve((message.text ?? "").trim());
      }
    }
  }

  private ensureChild(): void {
    if (this.child && this.child.exitCode === null && !this.child.killed) return;

    const python = voiceVenvPython();
    const script = localScriptPath();
    if (!fs.existsSync(python)) {
      throw new Error(
        "El dictado local (Whisper) no está instalado. Ejecuta Instalar.bat o scripts\\instalar-voz-local.ps1, o agrega una clave de OpenAI.",
      );
    }
    if (!fs.existsSync(script)) {
      throw new Error("No se encontró el script de dictado local (scripts\\stt_local.py).");
    }

    const child = spawn(python, [script, "--worker"], {
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
      env: {
        ...process.env,
        PYTHONIOENCODING: "utf-8",
        HF_HUB_DISABLE_SYMLINKS_WARNING: "1",
        HF_HUB_DISABLE_TELEMETRY: "1",
      },
    });
    this.child = child;
    this.buffer = "";

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => this.handleData(chunk));
    child.stderr.on("data", () => {
      /* advertencias de Python/HuggingFace: se ignoran para no ensuciar */
    });
    child.on("error", (error) => {
      if (this.child === child) this.child = null;
      this.failAll(new Error(`No se pudo iniciar el dictado local: ${error.message}`));
    });
    child.on("exit", () => {
      if (this.child === child) this.child = null;
      this.failAll(new Error("El dictado local se cerró inesperadamente."));
    });
  }

  private request(payload: Record<string, unknown>, timeoutMs: number): Promise<string> {
    this.ensureChild();
    const child = this.child;
    if (!child) return Promise.reject(new Error("El dictado local no está disponible."));
    const id = randomUUID();
    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("El dictado local tardó demasiado (tiempo de espera agotado)."));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        child.stdin.write(`${JSON.stringify({ id, ...payload })}\n`);
      } catch (error) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(
          new Error(
            `No se pudo enviar el audio al dictado local: ${error instanceof Error ? error.message : String(error)}`,
          ),
        );
      }
    });
  }

  transcribe(wavPath: string, lang: string, model: string): Promise<string> {
    return this.request({ wav: wavPath, lang, model }, 90_000);
  }

  /** Carga el modelo en segundo plano para que la primera frase no espere. */
  warmup(model: string): Promise<string> {
    return this.request({ warmup: true, model }, 120_000);
  }

  dispose(): void {
    this.failAll(new Error("Dictado local detenido."));
    try {
      this.child?.kill();
    } catch {
      /* ignorar */
    }
    this.child = null;
  }
}

export const localWhisper = new LocalWhisperWorker();
process.once("exit", () => localWhisper.dispose());

/** Precarga perezosa del dictado local (no rompe si Whisper no está instalado). */
export function warmupLocalWhisper(model: string): void {
  if (!fs.existsSync(voiceVenvPython())) return;
  localWhisper.warmup(model).catch(() => {
    /* se reintentará en la primera transcripción */
  });
}

// ---------------------------------------------------------------------------
// TTS neuronal local con Piper (español, sin claves): trabajador persistente
// ---------------------------------------------------------------------------

function appDataDir(): string {
  return process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
}

function piperVoiceDir(): string {
  return path.join(appDataDir(), "Xarman", "voices", "piper");
}

function piperScriptPath(): string {
  return path.resolve(__dirname, "..", "scripts", "tts_local.py");
}

function edgeScriptPath(): string {
  return path.resolve(__dirname, "..", "scripts", "tts_edge.py");
}

interface PiperPending {
  resolve: () => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

interface PiperResponse {
  id?: string;
  ok?: boolean;
  error?: string;
}

class LocalTtsWorker {
  private child: ChildProcessWithoutNullStreams | null = null;
  private buffer = "";
  private readonly pending = new Map<string, PiperPending>();

  constructor(
    private readonly scriptPath: string,
    private readonly label: string,
  ) {}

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
      let message: PiperResponse;
      try {
        message = JSON.parse(line) as PiperResponse;
      } catch {
        continue;
      }
      const key = String(message.id ?? "");
      const item = this.pending.get(key);
      if (!item) continue;
      this.pending.delete(key);
      clearTimeout(item.timer);
      if (message.error) item.reject(new Error(`${this.label}: ${message.error}`));
      else item.resolve();
    }
  }

  private ensureChild(): void {
    if (this.child && this.child.exitCode === null && !this.child.killed) return;
    const python = voiceVenvPython();
    const script = this.scriptPath;
    if (!fs.existsSync(python)) {
      throw new Error("El entorno de voz local (Whisper/Piper/Edge TTS) no está instalado.");
    }
    if (!fs.existsSync(script)) {
      throw new Error(`No se encontró scripts\\${path.basename(script)}.`);
    }
    const child = spawn(python, [script, "--worker"], {
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
      env: {
        ...process.env,
        PYTHONIOENCODING: "utf-8",
        HF_HUB_DISABLE_SYMLINKS_WARNING: "1",
        HF_HUB_DISABLE_TELEMETRY: "1",
      },
    });
    this.child = child;
    this.buffer = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => this.handleData(chunk));
    child.stderr.on("data", () => {
      /* advertencias de Python: ignorar */
    });
    child.on("error", (error) => {
      if (this.child === child) this.child = null;
      this.failAll(new Error(`No se pudo iniciar ${this.label}: ${error.message}`));
    });
    child.on("exit", () => {
      if (this.child === child) this.child = null;
      this.failAll(new Error(`${this.label} se cerró inesperadamente.`));
    });
  }

  private request(payload: Record<string, unknown>, timeoutMs: number): Promise<void> {
    this.ensureChild();
    const child = this.child;
    if (!child) return Promise.reject(new Error(`${this.label} no está disponible.`));
    const id = randomUUID();
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${this.label} tardó demasiado.`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        child.stdin.write(`${JSON.stringify({ id, ...payload })}\n`);
      } catch (error) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(
          new Error(
            `No se pudo enviar texto a ${this.label}: ${error instanceof Error ? error.message : String(error)}`,
          ),
        );
      }
    });
  }

  warmup(modelPath: string): Promise<void> {
    return this.request({ warmup: true, model: modelPath }, 120_000);
  }

  synthesize(text: string, outPath: string, modelPath: string): Promise<void> {
    return this.request({ text, model: modelPath, out: outPath }, 60_000);
  }

  synthesizeEdge(text: string, outPath: string, voice: string): Promise<void> {
    return this.request({ text, voice, out: outPath }, 60_000);
  }

  dispose(): void {
    this.failAll(new Error(`${this.label} detenida.`));
    try {
      this.child?.kill();
    } catch {
      /* ignorar */
    }
    this.child = null;
  }
}

export const localPiper = new LocalTtsWorker(piperScriptPath(), "Voz Piper");
export const localEdgeTts = new LocalTtsWorker(edgeScriptPath(), "Voz Microsoft Edge");
process.once("exit", () => {
  localPiper.dispose();
  localEdgeTts.dispose();
});

const DEFAULT_LOCAL_TTS_VOICE = "es-MX-JorgeNeural";
const DEFAULT_PIPER_VOICE = "es_MX-ald-medium";

function isEdgeVoice(voice: string): boolean {
  return /^[a-z]{2}-[A-Z]{2}-[A-Za-z0-9]+Neural$/.test(voice);
}

function piperModelPath(voice: string): string | null {
  if (!/^[A-Za-z0-9_.-]+$/.test(voice)) return null;
  return path.join(piperVoiceDir(), `${voice}.onnx`);
}

/** Precarga el modelo Piper en segundo plano (si está instalado). */
export function warmupLocalTts(store: Store): void {
  const voice = store.settings.local_tts_voice || "";
  if (!voice || voice === "windows" || isEdgeVoice(voice)) return;
  try {
    const model = piperModelPath(voice);
    if (!model) return;
    if (!fs.existsSync(model) || !fs.existsSync(`${model}.json`)) return;
    if (!fs.existsSync(piperScriptPath()) || !fs.existsSync(voiceVenvPython())) return;
    localPiper.warmup(model).catch(() => {
      /* se reintentará al sintetizar */
    });
  } catch {
    /* ignorar */
  }
}

async function synthesizeWithPiper(text: string, voice: string): Promise<SpeechOut> {
  const model = piperModelPath(voice);
  if (!model || !fs.existsSync(model) || !fs.existsSync(`${model}.json`)) {
    throw new Error("La voz Piper seleccionada no está descargada.");
  }
  const wavPath = path.join(os.tmpdir(), `xarman-piper-${randomUUID()}.wav`);
  try {
    await localPiper.synthesize(text, wavPath, model);
    if (!fs.existsSync(wavPath)) throw new Error("La voz Piper no generó audio.");
    const bytes = fs.readFileSync(wavPath);
    if (bytes.length === 0) throw new Error("La voz Piper devolvió audio vacío.");
    return { audio_base64: bytes.toString("base64"), mime: "audio/wav" };
  } finally {
    try {
      fs.unlinkSync(wavPath);
    } catch {
      /* ignorar */
    }
  }
}

async function synthesizeWithEdge(text: string, voice: string): Promise<SpeechOut> {
  if (!isEdgeVoice(voice)) throw new Error("Voz de Microsoft no válida.");
  const mp3Path = path.join(os.tmpdir(), `xarman-edge-${randomUUID()}.mp3`);
  try {
    await localEdgeTts.synthesizeEdge(text, mp3Path, voice);
    if (!fs.existsSync(mp3Path)) throw new Error("La voz de Microsoft no generó audio.");
    const bytes = fs.readFileSync(mp3Path);
    if (bytes.length === 0) throw new Error("La voz de Microsoft devolvió audio vacío.");
    return { audio_base64: bytes.toString("base64"), mime: "audio/mpeg" };
  } finally {
    try {
      fs.unlinkSync(mp3Path);
    } catch {
      /* ignorar */
    }
  }
}

/** Dictado local sin claves usando faster-whisper (requiere audio WAV del frontend). */
async function transcribeLocal(store: Store, raw: string): Promise<string> {
  let bytes: Buffer;
  try {
    bytes = Buffer.from(raw, "base64");
  } catch {
    throw new Error("El audio recibido no tiene un formato válido.");
  }
  if (bytes.length === 0) throw new Error("El audio recibido está vacío.");

  const wavPath = path.join(os.tmpdir(), `xarman-stt-${randomUUID()}.wav`);
  fs.writeFileSync(wavPath, bytes);
  try {
    const modelName = store.settings.local_stt_model || "base";
    return await localWhisper.transcribe(wavPath, "es", modelName);
  } finally {
    try {
      fs.unlinkSync(wavPath);
    } catch {
      /* ignorar */
    }
  }
}

/**
 * Genera voz a partir de texto:
 * - Si hay clave de OpenAI (y no se pide una voz local de prueba): usa su API (mp3).
 * - Si no: voz neuronal de Microsoft Edge (Jorge/Gonzalo/Álvaro…, necesita internet),
 *   con respaldo en Piper local (español, offline) y en la voz SAPI de Windows.
 */
export async function synthesizeSpeech(
  store: Store,
  text: string,
  voiceOverride?: string,
): Promise<SpeechOut> {
  const input = text.trim().slice(0, 4000);
  if (!input) throw new Error("No hay texto para sintetizar.");

  const apiKey = openaiKey(store);
  const forcedLocal = typeof voiceOverride === "string" && voiceOverride.trim().length > 0;
  if (!apiKey || forcedLocal) {
    const localVoice =
      (forcedLocal ? voiceOverride : store.settings.local_tts_voice)?.trim() ||
      DEFAULT_LOCAL_TTS_VOICE;

    if (localVoice === "windows") return synthesizeWithWindows(input);

    if (isEdgeVoice(localVoice)) {
      try {
        return await synthesizeWithEdge(input, localVoice);
      } catch {
        /* sin internet o fallo del servicio: probamos Piper local */
      }
      try {
        return await synthesizeWithPiper(input, DEFAULT_PIPER_VOICE);
      } catch {
        /* y si no, voz de Windows */
      }
      return synthesizeWithWindows(input);
    }

    try {
      return await synthesizeWithPiper(input, localVoice);
    } catch {
      /* voz Piper no instalada: probamos Edge por defecto */
    }
    try {
      return await synthesizeWithEdge(input, DEFAULT_LOCAL_TTS_VOICE);
    } catch {
      /* y si no, voz de Windows */
    }
    return synthesizeWithWindows(input);
  }

  const res = await providerFetch(
    `${OPENAI_BASE_URL}/audio/speech`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: store.settings.tts_model || "gpt-4o-mini-tts",
        voice: store.settings.voice_name || "onyx",
        input,
        response_format: "mp3",
      }),
    },
    90_000,
  );

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Error de síntesis de voz (${res.status}): ${extractError(errText)}`);
  }
  const buffer = Buffer.from(await res.arrayBuffer());
  if (buffer.length === 0) throw new Error("El servicio de voz devolvió audio vacío.");

  return { audio_base64: buffer.toString("base64"), mime: "audio/mpeg" };
}

const TTS_WINDOWS_SCRIPT = `
$ErrorActionPreference='Stop';
Add-Type -AssemblyName System.Speech;
$text=[IO.File]::ReadAllText($env:XARMAN_TTS_TEXT,[Text.Encoding]::UTF8);
$synth=New-Object System.Speech.Synthesis.SpeechSynthesizer;
$voices=@($synth.GetInstalledVoices() | ForEach-Object { $_.VoiceInfo });
$pick=$voices | Where-Object { $_.Culture.Name -like 'es*' -and $_.Gender -eq 'Male' } | Select-Object -First 1;
if(-not $pick){ $pick=$voices | Where-Object { $_.Culture.Name -like 'es*' } | Select-Object -First 1 };
if(-not $pick){ $pick=$voices | Where-Object { $_.Name -like '*David*' } | Select-Object -First 1 };
if($pick){ $synth.SelectVoice($pick.Name) };
$synth.SetOutputToWaveFile($env:XARMAN_TTS_OUT);
$synth.Speak($text);
$synth.Dispose();
`;

function runPowerShell(script: string, env: NodeJS.ProcessEnv, timeoutMs: number): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const child = spawn("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], {
      env: { ...process.env, ...env },
      windowsHide: true,
      stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve();
    };
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        /* ignorar */
      }
      finish(new Error("La voz local tardó demasiado (tiempo de espera agotado)."));
    }, timeoutMs);
    child.stderr.on("data", (chunk: Buffer) => {
      if (stderr.length < 10_000) stderr += chunk.toString("utf8");
    });
    child.on("error", (error) => {
      finish(new Error(`No se pudo iniciar la voz local: ${error.message}`));
    });
    child.on("close", (code) => {
      if (code === 0) finish();
      else finish(new Error(`Error de la voz local: ${(stderr.trim() || `código ${code ?? -1}`).slice(-300)}`));
    });
  });
}

/** Voz local de Windows (System.Speech) sin claves: devuelve WAV en base64. */
async function synthesizeWithWindows(text: string): Promise<SpeechOut> {
  const input = text.trim().slice(0, 4000);
  if (!input) throw new Error("No hay texto para sintetizar.");
  const wavPath = path.join(os.tmpdir(), `xarman-tts-${randomUUID()}.wav`);
  const textPath = path.join(os.tmpdir(), `xarman-tts-${randomUUID()}.txt`);
  fs.writeFileSync(textPath, input, "utf8");
  try {
    await runPowerShell(
      TTS_WINDOWS_SCRIPT,
      { XARMAN_TTS_TEXT: textPath, XARMAN_TTS_OUT: wavPath },
      60_000,
    );
    if (!fs.existsSync(wavPath)) throw new Error("La voz local de Windows no generó audio.");
    const bytes = fs.readFileSync(wavPath);
    if (bytes.length === 0) throw new Error("La voz local de Windows devolvió audio vacío.");
    return { audio_base64: bytes.toString("base64"), mime: "audio/wav" };
  } finally {
    try {
      fs.unlinkSync(wavPath);
    } catch {
      /* ignorar */
    }
    try {
      fs.unlinkSync(textPath);
    } catch {
      /* ignorar */
    }
  }
}
