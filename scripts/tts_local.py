"""Sintesis de voz local con Piper (neural, sin API keys ni internet).

Modo trabajador persistente (JSON-lines):
    python tts_local.py --worker
  stdin:  {"id": "1", "text": "Hola senor", "model": "ruta/al/modelo.onnx", "out": "ruta.wav"}
  stdout: {"id": "1", "ok": true}  o  {"id": "1", "error": "..."}

Mantiene el modelo Piper cargado en memoria entre respuestas (~0,3 s por frase).
"""

import json
import os
import sys
import wave
import warnings

os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")
os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")
warnings.filterwarnings("ignore")

from piper_tts import PiperVoice

_VOICES = {}


def get_voice(model_path: str) -> PiperVoice:
    if model_path not in _VOICES:
        _VOICES[model_path] = PiperVoice.load(model_path)
    return _VOICES[model_path]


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
            model_path = req["model"]
            voice = get_voice(model_path)
            if req.get("warmup"):
                response = {"id": req_id, "ok": True}
            else:
                text = str(req["text"]).strip()
                out_path = req["out"]
                with wave.open(out_path, "wb") as wav_file:
                    voice.synthesize_wav(text, wav_file)
                response = {"id": req_id, "ok": True}
        except Exception as error:  # noqa: BLE001 - se informa al cliente Node
            response = {"id": req_id, "error": f"{type(error).__name__}: {error}"}
        sys.stdout.write(json.dumps(response, ensure_ascii=False) + "\n")
        sys.stdout.flush()
    return 0


if __name__ == "__main__":
    if len(sys.argv) >= 2 and sys.argv[1] == "--worker":
        sys.exit(run_worker())
    sys.stderr.write("Uso: tts_local.py --worker\n")
    sys.exit(2)
