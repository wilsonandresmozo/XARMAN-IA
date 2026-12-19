"""Transcripcion local de voz con faster-whisper (sin API keys).

Dos modos:
  1) Un solo archivo:
       python stt_local.py archivo.wav [idioma] [modelo]
  2) Trabajador persistente (mantiene el modelo cargado en memoria para responder rapido):
       python stt_local.py --worker
     Lee lineas JSON por stdin: {"id": "1", "wav": "ruta.wav", "lang": "es", "model": "small"}
     Escribe lineas JSON por stdout: {"id": "1", "text": "..."} o {"id": "1", "error": "..."}

El WAV debe ser PCM de 16 bits (cualquier frecuencia; se remuestrea a 16 kHz).
"""

import json
import os
import sys
import warnings
import wave

os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")
os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")
warnings.filterwarnings("ignore")

import numpy as np
from faster_whisper import WhisperModel

DEFAULT_PROMPT = (
    "Conversacion en espanol con Xarman, asistente personal en un PC con Windows. "
    "Vocabulario: Xarman, PC, computadora, CPU, RAM, GPU, disco duro, memoria, "
    "archivos, carpetas, escritorio, OpenCode, navegador, captura de pantalla, "
    "bloc de notas, informacion del PC, hora, fecha."
)

_MODELS = {}


def get_model(name: str) -> WhisperModel:
    if name not in _MODELS:
        _MODELS[name] = WhisperModel(name, device="cpu", compute_type="int8")
    return _MODELS[name]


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


def transcribe_file(path: str, lang: str, model_name: str) -> str:
    audio = load_audio(path)
    if audio.size < 1600:  # menos de 0.1 s: silencio
        return ""
    model = get_model(model_name)
    segments, _info = model.transcribe(
        audio,
        language=None if lang == "auto" else lang,
        beam_size=2,
        condition_on_previous_text=False,
        initial_prompt=DEFAULT_PROMPT,
        temperature=0.0,
    )
    return " ".join(segment.text.strip() for segment in segments).strip()


def run_worker() -> int:
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        req_id = None
        try:
            req = json.loads(line)
            req_id = req.get("id")
            lang = req.get("lang") or "es"
            model_name = req.get("model") or "base"
            if req.get("warmup"):
                get_model(model_name)
                text = ""
            else:
                text = transcribe_file(req["wav"], lang, model_name)
            response = {"id": req_id, "text": text}
        except Exception as error:  # noqa: BLE001 - se informa al cliente Node
            response = {"id": req_id, "error": f"{type(error).__name__}: {error}"}
        sys.stdout.write(json.dumps(response, ensure_ascii=False) + "\n")
        sys.stdout.flush()
    return 0


def main() -> int:
    if len(sys.argv) >= 2 and sys.argv[1] == "--worker":
        return run_worker()
    if len(sys.argv) < 2:
        sys.stderr.write("Uso: stt_local.py archivo.wav [idioma] [modelo] | --worker\n")
        return 2
    audio_path = sys.argv[1]
    lang = sys.argv[2] if len(sys.argv) > 2 and sys.argv[2].strip() else "es"
    model_name = (
        sys.argv[3]
        if len(sys.argv) > 3 and sys.argv[3].strip()
        else (os.environ.get("XARMAN_WHISPER_MODEL") or "base")
    )
    text = transcribe_file(audio_path, lang, model_name)
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stdout.write(text)
    return 0


if __name__ == "__main__":
    sys.exit(main())
