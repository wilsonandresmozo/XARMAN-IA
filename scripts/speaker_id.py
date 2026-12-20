#!/usr/bin/env python3
"""XARMAN - Identificacion de voz local (huella de voz) con ONNX Runtime.

Modelo: 3D-Speaker CAM++ (zh-en 16k, 192 dimensiones) en formato ONNX.
Extrae el embedding de un WAV 16 kHz mono y lo devuelve normalizado (L2).

Uso como trabajador persistente (JSON-lines por stdin/stdout):
  python speaker_id.py --worker --model <modelo.onnx>
  -> {"id": "...", "action": "embed", "wav": "C:/ruta/audio.wav"}
  <- {"id": "...", "ok": true, "embedding": [...], "duration": 6.2}
  -> {"id": "...", "action": "warmup"}
  <- {"id": "...", "ok": true}
"""
import argparse
import json
import os
import sys
import wave

import numpy as np
import onnxruntime as ort

SAMPLE_RATE = 16000
WINDOW = "hamming"
LOW_FREQ = 20.0
HIGH_FREQ = 0.0


def read_wav(path):
    """Lee un WAV PCM (8/16/24/32 bits) y devuelve float32 mono a 16 kHz."""
    with wave.open(path, "rb") as w:
        channels = w.getnchannels()
        width = w.getsampwidth()
        sr = w.getframerate()
        frames = w.readframes(w.getnframes())
    if width == 2:
        samples = np.frombuffer(frames, dtype="<i2").astype(np.float32) / 32768.0
    elif width == 1:
        samples = (np.frombuffer(frames, dtype=np.uint8).astype(np.float32) - 128.0) / 128.0
    elif width == 4:
        samples = np.frombuffer(frames, dtype="<i4").astype(np.float32) / 2147483648.0
    elif width == 3:
        raw = np.frombuffer(frames, dtype=np.uint8).reshape(-1, 3).astype(np.int32)
        vals = raw[:, 0] | (raw[:, 1] << 8) | (raw[:, 2] << 16)
        vals = np.where(vals >= 0x800000, vals - 0x1000000, vals)
        samples = vals.astype(np.float32) / 8388608.0
    else:
        raise ValueError(f"Formato WAV no soportado (ancho={width})")
    if channels > 1:
        samples = samples.reshape(-1, channels).mean(axis=1)
    if sr != SAMPLE_RATE and len(samples) > 1:
        ratio = SAMPLE_RATE / float(sr)
        out_len = max(1, int(round(len(samples) * ratio)))
        x_old = np.linspace(0.0, 1.0, num=len(samples), endpoint=False)
        x_new = np.linspace(0.0, 1.0, num=out_len, endpoint=False)
        samples = np.interp(x_new, x_old, samples).astype(np.float32)
    return np.asarray(samples, dtype=np.float32)


def trim_silence(samples, sr=SAMPLE_RATE, frame_ms=20.0, threshold_ratio=0.08):
    """Recorta silencio inicial/final para que el embedding se centre en la voz."""
    if len(samples) < int(sr * 0.25):
        return samples
    fl = int(sr * frame_ms / 1000.0)
    if fl <= 1:
        return samples
    n = len(samples) // fl
    if n < 2:
        return samples
    frames = samples[: n * fl].reshape(n, fl)
    rms = np.sqrt(np.mean(frames * frames, axis=1))
    peak = float(rms.max())
    if peak <= 1e-5:
        return samples
    active = np.where(rms > max(0.006, peak * threshold_ratio))[0]
    if len(active) == 0:
        return samples
    start = max(0, int(active[0]) * fl - int(sr * 0.05))
    end = min(len(samples), (int(active[-1]) + 1) * fl + int(sr * 0.08))
    trimmed = samples[start:end]
    return trimmed if len(trimmed) > int(sr * 0.25) else samples


def _mel_scale(f):
    return 1127.0 * np.log(1.0 + f / 700.0)


def _inv_mel(m):
    return 700.0 * (np.exp(m / 1127.0) - 1.0)


def _mel_filterbank(sr, n_fft, n_mels, low_freq, high_freq):
    nyq = sr / 2.0
    if high_freq <= 0:
        high_freq = nyq + high_freq
    low_mel = _mel_scale(low_freq)
    high_mel = _mel_scale(high_freq)
    mel_points = np.linspace(low_mel, high_mel, n_mels + 2)
    bins = np.floor((n_fft + 1) * _inv_mel(mel_points) / sr).astype(int)
    fb = np.zeros((n_fft // 2 + 1, n_mels), dtype=np.float32)
    for m in range(1, n_mels + 1):
        left, center, right = int(bins[m - 1]), int(bins[m]), int(bins[m + 1])
        if center <= left:
            center = left + 1
        if right <= center:
            right = center + 1
        for k in range(left, center):
            if 0 <= k < fb.shape[0]:
                fb[k, m - 1] = (k - left) / float(center - left)
        for k in range(center, right):
            if 0 <= k < fb.shape[0]:
                fb[k, m - 1] = (right - k) / float(right - center)
    return fb


def compute_fbank(
    samples,
    sr=SAMPLE_RATE,
    n_mels=80,
    frame_len_ms=25.0,
    frame_shift_ms=10.0,
    win=WINDOW,
    low_freq=LOW_FREQ,
    high_freq=HIGH_FREQ,
    preemph=0.97,
):
    """Fbank tipo Kaldi (80 mel, ventana hamming) con normalizacion de media global."""
    x = np.asarray(samples, dtype=np.float32) * 32768.0
    frame_len = int(round(sr * frame_len_ms / 1000.0))
    frame_shift = int(round(sr * frame_shift_ms / 1000.0))
    if len(x) < frame_len:
        x = np.pad(x, (0, frame_len - len(x)))
    n_frames = 1 + (len(x) - frame_len) // frame_shift
    idx = np.arange(frame_len)[None, :] + np.arange(n_frames)[:, None] * frame_shift
    frames = x[idx].copy()
    frames -= frames.mean(axis=1, keepdims=True)
    if preemph != 0.0:
        first = frames[:, 0].copy()
        frames[:, 1:] = frames[:, 1:] - preemph * frames[:, :-1]
        frames[:, 0] = first - preemph * first
    if win == "hamming":
        w = 0.54 - 0.46 * np.cos(2.0 * np.pi * np.arange(frame_len) / (frame_len - 1))
    else:
        w = 0.5 - 0.5 * np.cos(2.0 * np.pi * np.arange(frame_len) / (frame_len - 1))
        w = w ** 0.85
    frames *= w[None, :]
    n_fft = 1
    while n_fft < frame_len:
        n_fft *= 2
    spec = np.fft.rfft(frames, n=n_fft)
    power = (spec.real ** 2 + spec.imag ** 2).astype(np.float32)
    fb = _mel_filterbank(sr, n_fft, n_mels, low_freq, high_freq)
    mel = power @ fb
    mel = np.maximum(mel, 1e-10)
    feats = np.log(mel).astype(np.float32)
    feats = feats - feats.mean(axis=0, keepdims=True)
    return feats


class SpeakerEmbedder:
    def __init__(self, model_path):
        opts = ort.SessionOptions()
        opts.intra_op_num_threads = 1
        opts.inter_op_num_threads = 1
        opts.log_severity_level = 3
        self.session = ort.InferenceSession(
            model_path, sess_options=opts, providers=["CPUExecutionProvider"]
        )
        self.input_name = self.session.get_inputs()[0].name

    def embed(self, samples):
        feats = compute_fbank(samples)
        if feats.shape[0] < 8:
            raise ValueError("El audio es demasiado corto para identificar la voz.")
        out = self.session.run(None, {self.input_name: feats[None, :, :]})[0]
        emb = np.asarray(out[0], dtype=np.float32)
        norm = float(np.linalg.norm(emb))
        if not np.isfinite(norm) or norm <= 1e-8:
            raise ValueError("No se pudo calcular la huella de voz.")
        return emb / norm


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--worker", action="store_true")
    parser.add_argument("--model", default="")
    parser.add_argument("--wav", default="")
    args = parser.parse_args()

    if not args.worker:
        if not args.model or not args.wav:
            print("Uso: speaker_id.py --model <modelo.onnx> --wav <audio.wav>")
            sys.exit(2)
        embedder = SpeakerEmbedder(args.model)
        samples = trim_silence(read_wav(args.wav))
        emb = embedder.embed(samples)
        print(json.dumps({"embedding": [float(v) for v in emb], "duration": len(samples) / SAMPLE_RATE}))
        return

    if not args.model or not os.path.isfile(args.model):
        sys.stderr.write("Modelo de huella de voz no encontrado.\n")
        sys.exit(1)

    embedder = None
    warm_error = None
    try:
        embedder = SpeakerEmbedder(args.model)
    except Exception as exc:  # se reintenta en la siguiente peticion
        warm_error = str(exc)

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        req_id = None
        try:
            req = json.loads(line)
            req_id = req.get("id")
            action = str(req.get("action") or "embed").lower()
            if action == "warmup":
                if embedder is None:
                    embedder = SpeakerEmbedder(args.model)
                resp = {"id": req_id, "ok": True}
            elif action == "embed":
                if embedder is None:
                    embedder = SpeakerEmbedder(args.model)
                wav = str(req.get("wav") or "")
                if not wav or not os.path.isfile(wav):
                    raise ValueError("No se encontro el archivo de audio.")
                samples = trim_silence(read_wav(wav))
                duration = len(samples) / float(SAMPLE_RATE)
                if duration < 0.25:
                    raise ValueError("El audio es demasiado corto para identificar la voz.")
                emb = embedder.embed(samples)
                resp = {
                    "id": req_id,
                    "ok": True,
                    "embedding": [round(float(v), 6) for v in emb],
                    "duration": round(duration, 2),
                }
            else:
                raise ValueError(f"Accion desconocida: {action}")
        except Exception as exc:
            resp = {"id": req_id, "error": str(exc)}
        sys.stdout.write(json.dumps(resp, ensure_ascii=False) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
