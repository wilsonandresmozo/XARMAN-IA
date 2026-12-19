"""Sintesis de voz neuronal de Microsoft Edge (edge-tts), sin API keys.

Modo trabajador persistente (JSON-lines):
    python tts_edge.py --worker
  stdin:  {"id": "1", "text": "Hola senor", "voice": "es-MX-JorgeNeural", "out": "ruta.mp3"}
  stdout: {"id": "1", "ok": true}  o  {"id": "1", "error": "..."}

Necesita conexion a internet; si falla, el backend usa Piper/Windows como respaldo.
"""

import asyncio
import json
import os
import sys
import warnings

os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")
warnings.filterwarnings("ignore")

import edge_tts


async def synthesize(text: str, voice: str, out_path: str) -> None:
    communicate = edge_tts.Communicate(text, voice)
    await communicate.save(out_path)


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
            text = str(req["text"]).strip()
            voice = str(req.get("voice") or "es-MX-JorgeNeural").strip()
            out_path = str(req["out"])
            if not text:
                raise ValueError("Texto vacío.")
            asyncio.run(synthesize(text, voice, out_path))
            response = {"id": req_id, "ok": True}
        except Exception as error:  # noqa: BLE001 - se informa al cliente Node
            response = {"id": req_id, "error": f"{type(error).__name__}: {error}"}
        sys.stdout.write(json.dumps(response, ensure_ascii=False) + "\n")
        sys.stdout.flush()
    return 0


if __name__ == "__main__":
    if len(sys.argv) >= 2 and sys.argv[1] == "--worker":
        sys.exit(run_worker())
    sys.stderr.write("Uso: tts_edge.py --worker\n")
    sys.exit(2)
