import { extractError, OPENAI_BASE_URL, providerFetch } from "./llm";
import type { Store } from "./state";

export interface SpeechOut {
  audio_base64: string;
  mime: string;
}

function openaiKey(store: Store): string {
  const key = store.secrets.get("openai_api_key");
  if (!key) {
    throw new Error(
      "La voz usa la API de OpenAI. Guarda tu clave de OpenAI en Ajustes para activarla.",
    );
  }
  return key;
}

function filenameForMime(mime: string): string {
  if (mime.includes("wav")) return "audio.wav";
  if (mime.includes("mpeg") || mime.includes("mp3")) return "audio.mp3";
  if (mime.includes("mp4") || mime.includes("m4a")) return "audio.m4a";
  if (mime.includes("ogg")) return "audio.ogg";
  return "audio.webm";
}

/** Transcribe audio (base64) a texto usando la API de transcripción de OpenAI. */
export async function transcribeAudio(
  store: Store,
  audioBase64: string,
  mime: string,
): Promise<string> {
  const apiKey = openaiKey(store);

  const raw = (audioBase64.includes(",") ? audioBase64.split(",").pop() : audioBase64)?.trim() ?? "";
  if (!raw) throw new Error("No se recibió audio para transcribir.");
  if (raw.length > 30_000_000) throw new Error("El audio es demasiado largo.");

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

/** Genera voz (mp3 en base64) a partir de texto usando la API de voz de OpenAI. */
export async function synthesizeSpeech(store: Store, text: string): Promise<SpeechOut> {
  const apiKey = openaiKey(store);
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
