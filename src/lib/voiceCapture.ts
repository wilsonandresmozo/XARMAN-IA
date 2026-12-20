/**
 * Captura de micrófono en el navegador (Edge) con Web Audio API:
 *  - Modo manual (push-to-talk): graba mientras se mantiene pulsado y devuelve un WAV 16 kHz.
 *  - Modo manos libres (VAD): detecta cuando empiezas y terminas de hablar y entrega
 *    automáticamente cada frase como un WAV 16 kHz listo para transcribir.
 */

export function resampleTo16k(samples: Float32Array, inputRate: number): Float32Array {
  if (inputRate === 16000) return samples;
  const ratio = inputRate / 16000;
  const outLen = Math.max(0, Math.floor(samples.length / ratio));
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const i0 = Math.floor(pos);
    const i1 = Math.min(samples.length - 1, i0 + 1);
    const frac = pos - i0;
    out[i] = (samples[i0] ?? 0) * (1 - frac) + (samples[i1] ?? 0) * frac;
  }
  return out;
}

/** Codifica muestras mono a 16 kHz como WAV PCM 16-bit. */
export function encodeWav16k(samples: Float32Array): Blob {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const writeStr = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
  };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + samples.length * 2, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, 16000, true);
  view.setUint32(28, 32000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, samples.length * 2, true);
  let offset = 44;
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    offset += 2;
  }
  return new Blob([buffer], { type: "audio/wav" });
}

export interface VadCallbacks {
  onSpeechStart?: () => void;
  onSegment?: (wav: Blob) => void;
  /** Se dispara cuando hubo inicio de voz pero el segmento se descartó (ruido muy corto). */
  onSegmentDropped?: () => void;
}

export class VoiceCapture {
  private stream: MediaStream | null = null;
  private ctx: AudioContext | null = null;
  private processor: ScriptProcessorNode | null = null;
  private sink: GainNode | null = null;

  private manualActive = false;
  private manualChunks: Float32Array[] = [];

  private vadActive = false;
  private vadCallbacks: VadCallbacks = {};
  private preRoll: Float32Array[] = [];
  private preRollSamples = 0;
  private segment: Float32Array[] = [];
  private segmentSamples = 0;
  private inSpeech = false;
  private speechRun = 0;
  private calibratedFrames = 0;
  private speechFramesSinceCalibration = 0;
  private noiseFloor = 0.012;

  isInitialized(): boolean {
    return Boolean(this.ctx && this.stream);
  }

  async ensureStarted(): Promise<void> {
    if (this.ctx && this.stream) {
      if (this.ctx.state === "suspended") {
        try {
          await this.ctx.resume();
        } catch {
          /* se reintentará con el próximo gesto */
        }
      }
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("Este entorno no permite acceder al micrófono.");
    }
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
    const AudioCtor: typeof AudioContext =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new AudioCtor();
    const source = ctx.createMediaStreamSource(stream);
    const processor = ctx.createScriptProcessor(4096, 1, 1);
    const sink = ctx.createGain();
    sink.gain.value = 0; // silencio: solo mantiene vivo el procesador
    processor.onaudioprocess = (event) => {
      const data = event.inputBuffer.getChannelData(0);
      this.handleAudio(new Float32Array(data));
    };
    source.connect(processor);
    processor.connect(sink);
    sink.connect(ctx.destination);

    this.stream = stream;
    this.ctx = ctx;
    this.processor = processor;
    this.sink = sink;

    if (ctx.state === "suspended") {
      try {
        await ctx.resume();
      } catch {
        /* se reintentará con un clic/tecla */
      }
    }
  }

  async resume(): Promise<void> {
    if (this.ctx && this.ctx.state === "suspended") {
      try {
        await this.ctx.resume();
      } catch {
        /* ignorar */
      }
    }
  }

  // --------------------------- Push-to-talk ---------------------------

  startManual(): void {
    this.manualActive = true;
    this.manualChunks = [];
  }

  stopManual(): Blob | null {
    if (!this.manualActive) return null;
    this.manualActive = false;
    const sampleRate = this.ctx?.sampleRate ?? 48000;
    const total = this.manualChunks.reduce((acc, chunk) => acc + chunk.length, 0);
    const chunks = this.manualChunks;
    this.manualChunks = [];
    if (total < sampleRate * 0.2) return null;
    const merged = new Float32Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.length;
    }
    return encodeWav16k(resampleTo16k(merged, sampleRate));
  }

  // --------------------------- Manos libres (VAD) ---------------------------

  startVad(callbacks: VadCallbacks): void {
    this.vadCallbacks = callbacks;
    this.vadActive = true;
    this.resetVad();
  }

  stopVad(): void {
    this.vadActive = false;
    this.resetVad();
  }

  private resetVad(): void {
    this.preRoll = [];
    this.preRollSamples = 0;
    this.segment = [];
    this.segmentSamples = 0;
    this.inSpeech = false;
    this.speechRun = 0;
    this.calibratedFrames = 0;
    this.speechFramesSinceCalibration = 0;
    this.noiseFloor = 0.012;
  }

  private handleAudio(chunk: Float32Array): void {
    if (this.manualActive) this.manualChunks.push(chunk);
    if (!this.vadActive) return;

    const sampleRate = this.ctx?.sampleRate ?? 48000;
    const frameDur = chunk.length / sampleRate;

    let sum = 0;
    for (let i = 0; i < chunk.length; i++) sum += chunk[i] * chunk[i];
    const rms = Math.sqrt(sum / chunk.length);

    // Calibración inicial del ruido ambiente (primeros ~0.6 s) + adaptación suave en silencios.
    if (this.calibratedFrames < 6) {
      this.calibratedFrames++;
      this.noiseFloor = Math.min(0.05, Math.max(0.006, this.noiseFloor * 0.6 + rms * 0.4));
    } else if (!this.inSpeech && rms < 0.012) {
      this.noiseFloor = this.noiseFloor * 0.995 + rms * 0.005;
    }
    const threshold = Math.max(0.018, this.noiseFloor * 3.2);
    const isSpeech = rms > threshold;

    if (!this.inSpeech) {
      // Guardamos ~0.35 s de audio previo para no cortar el inicio de la frase.
      this.preRoll.push(chunk);
      this.preRollSamples += chunk.length;
      const maxPreRoll = Math.floor(sampleRate * 0.35);
      while (this.preRollSamples > maxPreRoll && this.preRoll.length > 0) {
        const removed = this.preRoll.shift();
        if (removed) this.preRollSamples -= removed.length;
      }

      if (isSpeech) {
        this.speechRun++;
        if (this.speechRun >= 2) {
          this.inSpeech = true;
          this.segment = [...this.preRoll];
          this.segmentSamples = this.preRollSamples;
          this.silenceRunReset();
          this.vadCallbacks.onSpeechStart?.();
        }
      } else {
        this.speechRun = 0;
      }
      return;
    }

    // En medio de una frase
    this.segment.push(chunk);
    this.segmentSamples += chunk.length;
    if (isSpeech) {
      this.silenceRunReset();
    } else {
      this.speechFramesSinceCalibration++;
    }

    const silenceDuration = this.speechFramesSinceCalibration * frameDur;
    const tooLong = this.segmentSamples / sampleRate > 16;

    // 1.15 s de silencio para dar margen a pausas naturales sin cortar frases.
    if (silenceDuration >= 1.15 || tooLong) {
      const chunks = this.segment;
      const total = this.segmentSamples;
      const callbacks = this.vadCallbacks;
      const hadSpeech = this.speechRun >= 2;
      this.resetVad();

      if (!hadSpeech || total === 0) {
        callbacks.onSegmentDropped?.();
        return;
      }
      // Recortamos ~0.25 s de silencio final para acortar el audio.
      const keep = Math.max(0, total - Math.floor(sampleRate * 0.25));
      const merged = new Float32Array(keep);
      let offset = 0;
      for (const piece of chunks) {
        if (offset >= keep) break;
        const len = Math.min(piece.length, keep - offset);
        merged.set(len === piece.length ? piece : piece.subarray(0, len), offset);
        offset += len;
      }
      if (merged.length > sampleRate * 0.3) {
        callbacks.onSegment?.(encodeWav16k(resampleTo16k(merged, sampleRate)));
      } else {
        callbacks.onSegmentDropped?.();
      }
    }
  }

  // --------------------------- Limpieza ---------------------------

  private silenceRunReset(): void {
    this.speechFramesSinceCalibration = 0;
  }

  async close(): Promise<void> {
    this.vadActive = false;
    this.manualActive = false;
    this.manualChunks = [];
    this.resetVad();
    try {
      this.processor?.disconnect();
    } catch {
      /* ignorar */
    }
    try {
      this.sink?.disconnect();
    } catch {
      /* ignorar */
    }
    try {
      this.stream?.getTracks().forEach((track) => track.stop());
    } catch {
      /* ignorar */
    }
    try {
      await this.ctx?.close();
    } catch {
      /* ignorar */
    }
    this.stream = null;
    this.ctx = null;
    this.processor = null;
    this.sink = null;
  }
}
