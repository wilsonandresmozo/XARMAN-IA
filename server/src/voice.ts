import { spawn } from "node:child_process";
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

/** Dictado local sin claves usando faster-whisper (requiere audio WAV del frontend). */
async function transcribeLocal(store: Store, raw: string): Promise<string> {
  let bytes: Buffer;
  try {
    bytes = Buffer.from(raw, "base64");
  } catch {
    throw new Error("El audio recibido no tiene un formato válido.");
  }
  if (bytes.length === 0) throw new Error("El audio recibido está vacío.");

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

  const wavPath = path.join(os.tmpdir(), `xarman-stt-${randomUUID()}.wav`);
  fs.writeFileSync(wavPath, bytes);
  try {
    const modelName = store.settings.local_stt_model || "small";
    return await new Promise<string>((resolve, reject) => {
      const child = spawn(python, [script, wavPath, "es", modelName], {
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      let settled = false;
      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fn();
      };
      const timer = setTimeout(() => {
        try {
          child.kill();
        } catch {
          /* ignorar */
        }
        finish(() =>
          reject(new Error("El dictado local tardó demasiado (tiempo de espera agotado).")),
        );
      }, 120_000);

      child.stdout.on("data", (chunk: Buffer) => {
        if (stdout.length < 200_000) stdout += chunk.toString("utf8");
      });
      child.stderr.on("data", (chunk: Buffer) => {
        if (stderr.length < 20_000) stderr += chunk.toString("utf8");
      });
      child.on("error", (error) => {
        finish(() => reject(new Error(`No se pudo iniciar el dictado local: ${error.message}`)));
      });
      child.on("close", (code) => {
        if (code === 0) {
          finish(() => resolve(stdout.trim()));
        } else {
          const detail = stderr.trim().slice(-300) || `código ${code ?? -1}`;
          finish(() => reject(new Error(`Error del dictado local: ${detail}`)));
        }
      });
    });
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
 * - Si hay clave de OpenAI: usa su API de voz (mp3).
 * - Si no: usa la voz local de Windows (SAPI, WAV), sin claves ni internet.
 */
export async function synthesizeSpeech(store: Store, text: string): Promise<SpeechOut> {
  const apiKey = openaiKey(store);
  if (!apiKey) {
    return synthesizeWithWindows(text);
  }
  const input = text.trim().slice(0, 4000);
  if (!input) throw new Error("No hay texto para sintetizar.");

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
