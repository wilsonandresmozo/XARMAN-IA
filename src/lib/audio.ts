/** Utilidades de audio del frontend (grabación push-to-talk y reproducción de voz). */

export function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result ?? "");
      const comma = result.indexOf(",");
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(new Error("No se pudo leer el audio grabado."));
    reader.readAsDataURL(blob);
  });
}

export interface PlaybackHandle {
  stop: () => void;
}

export function playAudioBase64(
  base64: string,
  mime: string,
  onEnded?: () => void,
): PlaybackHandle {
  const audio = new Audio(`data:${mime};base64,${base64}`);
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    onEnded?.();
  };
  audio.onended = finish;
  audio.onerror = finish;
  void audio.play().catch(finish);
  return {
    stop: () => {
      try {
        audio.pause();
        audio.currentTime = 0;
      } catch {
        /* ignorar */
      }
      finish();
    },
  };
}

/** Limpia texto para voz: quita markdown básico para que suene natural. */
export function cleanForSpeech(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, " bloque de código omitido. ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/[*_#>~]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

// ---------------------------------------------------------------------------
// Voz local sin claves (Web Speech API de Edge/Windows)
// ---------------------------------------------------------------------------

export function localTtsAvailable(): boolean {
  return typeof window !== "undefined" && "speechSynthesis" in window;
}

function pickSpanishVoice(voices: SpeechSynthesisVoice[]): SpeechSynthesisVoice | undefined {
  const spanish = voices.filter((v) => v.lang.toLowerCase().startsWith("es"));
  const maleHints = [
    "pablo",
    "jorge",
    "raul",
    "raúl",
    "alvaro",
    "álvaro",
    "diego",
    "carlos",
    "juan",
    "gonzalo",
    "mateo",
    "male",
    "hombre",
  ];
  const preferred =
    spanish.find((v) =>
      maleHints.some((hint) => v.name.toLowerCase().includes(hint)),
    ) ??
    spanish.find((v) => /natural|online|google/i.test(v.name)) ??
    spanish[0];
  if (preferred) return preferred;
  // Si no hay voces en español instaladas, al menos una masculina en inglés.
  return (
    voices.find((v) => v.name.toLowerCase().includes("david")) ??
    voices.find((v) => v.name.toLowerCase().includes("male")) ??
    voices[0]
  );
}

/**
 * Habla usando la voz local del sistema (Windows/Edge), sin consumir API de OpenAI.
 * Devuelve un manejador para detener la reproducción.
 */
export function speakLocal(
  text: string,
  preferredVoice: string,
  onEnded?: () => void,
): PlaybackHandle {
  const synth = window.speechSynthesis;
  synth.cancel();
  const utterance = new SpeechSynthesisUtterance(text);
  const voice = pickSpanishVoice(synth.getVoices());
  if (voice) {
    utterance.voice = voice;
    utterance.lang = voice.lang;
  } else {
    utterance.lang = "es-ES";
  }
  // Si el usuario eligió una voz concreta y está instalada, respetarla cuando sea compatible.
  if (preferredVoice) {
    const exact = synth
      .getVoices()
      .find((v) => v.name.toLowerCase().includes(preferredVoice.toLowerCase()));
    if (exact) {
      utterance.voice = exact;
      utterance.lang = exact.lang;
    }
  }
  utterance.rate = 1.02;
  utterance.pitch = 0.92;

  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    onEnded?.();
  };
  utterance.onend = finish;
  utterance.onerror = finish;

  synth.speak(utterance);
  return {
    stop: () => {
      try {
        synth.cancel();
      } catch {
        /* ignorar */
      }
      finish();
    },
  };
}

export interface LocalRecognitionResultEvent {
  resultIndex: number;
  results: ArrayLike<{
    isFinal: boolean;
    0: { transcript: string };
  }>;
}

export interface LocalRecognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: LocalRecognitionResultEvent) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

export type LocalRecognitionCtor = new () => LocalRecognition;

/** Obtiene el reconocedor de voz nativo del navegador (Edge/Chrome), si existe. */
export function getLocalRecognitionCtor(): LocalRecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    SpeechRecognition?: LocalRecognitionCtor;
    webkitSpeechRecognition?: LocalRecognitionCtor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}
