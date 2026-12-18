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
