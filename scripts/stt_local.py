"""Transcripcion local de voz con faster-whisper (sin API keys).

Uso: python stt_local.py archivo.wav [idioma] [modelo]
  - archivo.wav debe ser PCM 16-bit mono (cualquier frecuencia; se remuestrea a 16 kHz).
  - idioma: codigo ISO ("es", "en", ...) o "auto". Por defecto "es".
  - Modelo: argumento opcional o variable XARMAN_WHISPER_MODEL (por defecto "small").

Imprime unicamente el texto reconocido en stdout.
"""

import os
import sys
import wave

import numpy as np
from faster_whisper import WhisperModel


def load_audio(path: str) -> np.ndarray:
    with wave.open(path, "rb") as w:
        sr = w.getframerate()
        channels = w.getnchannels()
        width = w.getsampwidth()
        frames = w.readframes(w.getnframes())

    if width != 2:
        raise ValueError("Solo se admite audio WAV PCM de 16 bits.")

    data = np.frombuffer(frames, dtype=np.int16).astype(np.float32) / 32768.0
    if channels > 1:
        data = data.reshape(-1, channels).mean(axis=1)

    if sr != 16000 and data.size > 0:
        target_len = int(len(data) * 16000 / sr)
        if target_len <= 0:
            return np.zeros(0, dtype=np.float32)
        data = np.interp(
            np.linspace(0, len(data) - 1, target_len),
            np.arange(len(data)),
            data,
        ).astype(np.float32)

    return data.astype(np.float32)


def main() -> int:
    if len(sys.argv) < 2:
        sys.stderr.write("Uso: stt_local.py archivo.wav [idioma]\n")
        return 2

    audio_path = sys.argv[1]
    lang_arg = sys.argv[2] if len(sys.argv) > 2 and sys.argv[2].strip() else ""
    lang = lang_arg or os.environ.get("XARMAN_STT_LANG") or "es"
    model_arg = sys.argv[3] if len(sys.argv) > 3 and sys.argv[3].strip() else ""
    model_name = model_arg or os.environ.get("XARMAN_WHISPER_MODEL") or "small"

    # Vocabulario habitual para sesgar la transcripcion hacia los terminos que usa XARMAN.
    prompt = (
        "Conversacion en espanol con Xarman, asistente personal en un PC con Windows. "
        "Vocabulario: Xarman, PC, computadora, CPU, RAM, GPU, disco duro, memoria, "
        "archivos, carpetas, escritorio, OpenCode, navegador, captura de pantalla, "
        "bloc de notas, informacion del PC, hora, fecha."
    )

    audio = load_audio(audio_path)
    if audio.size < 1600:  # menos de 0.1 s: silencio
        return 0

    model = WhisperModel(model_name, device="cpu", compute_type="int8")
    segments, _info = model.transcribe(
        audio,
        language=None if lang == "auto" else lang,
        beam_size=2,
        condition_on_previous_text=False,
        initial_prompt=prompt,
        temperature=0.0,
    )
    text = " ".join(segment.text.strip() for segment in segments).strip()

    sys.stdout.reconfigure(encoding="utf-8")
    sys.stdout.write(text)
    return 0


if __name__ == "__main__":
    sys.exit(main())
