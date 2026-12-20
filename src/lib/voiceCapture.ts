/**
 * Captura de micrófono en el navegador (Edge) con Web Audio API:
 *  - Modo manual (push-to-talk): graba mientras se mantiene pulsado y devuelve un WAV 16 kHz.
 *  - Modo manos libres (VAD): detecta cuando empiezas y terminas de hablar y entrega
 *    automáticamente cada frase como un WAV 16 kHz listo para transcribir.
 *  - Selección de micrófono (o automático siguiendo el predeterminado de Windows),
 *    sensibilidad del VAD, procesamiento de audio y reconexión automática cuando se
 *    desconecta o conecta un micrófono (p. ej. un set de audio).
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

// ---------------------------------------------------------------------------
// Configuración del micrófono y umbral del VAD
// ---------------------------------------------------------------------------

export interface MicConfig {
  /** deviceId concreto de Edge; vacío/indefinido = micrófono predeterminado del sistema */
  deviceId?: string;
  /** Etiqueta del micrófono para reencontrarlo si cambia el deviceId interno */
  label?: string;
  echoCancellation?: boolean;
  noiseSuppression?: boolean;
  autoGainControl?: boolean;
}

export interface MicSettingsLike {
  mic_device_id?: string;
  mic_device_label?: string;
  mic_echo_cancellation?: boolean;
  mic_noise_suppression?: boolean;
  mic_auto_gain?: boolean;
}

export function micConfigFrom(settings: MicSettingsLike | null | undefined): MicConfig {
  return {
    deviceId: String(settings?.mic_device_id ?? "").trim() || undefined,
    label: String(settings?.mic_device_label ?? "").trim() || undefined,
    echoCancellation: settings?.mic_echo_cancellation !== false,
    noiseSuppression: settings?.mic_noise_suppression !== false,
    autoGainControl: settings?.mic_auto_gain !== false,
  };
}

export function micConfigKey(config: MicConfig): string {
  return JSON.stringify([
    config.deviceId ?? "",
    config.label ?? "",
    config.echoCancellation !== false,
    config.noiseSuppression !== false,
    config.autoGainControl !== false,
  ]);
}

export function normalizeMicSensitivity(value: number | undefined): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return 5;
  return Math.min(10, Math.max(1, Math.round(n)));
}

/**
 * Umbral RMS para considerar voz en el VAD.
 * Sensibilidad 5 = valores históricos (base 0.018, factor 3.2 sobre el ruido ambiente).
 * 1 = más estricto (solo voz fuerte); 10 = más sensible (voz suave).
 */
export function vadThreshold(sensitivity: number | undefined, noiseFloor: number): number {
  const sens = normalizeMicSensitivity(sensitivity);
  const base = 0.01 + (10 - sens) * 0.0016;
  const factor = 1.7 + (10 - sens) * 0.3;
  return Math.max(base, noiseFloor * factor);
}

// ---------------------------------------------------------------------------
// Dispositivos de entrada y apertura del stream
// ---------------------------------------------------------------------------

export interface MicDeviceInfo {
  deviceId: string;
  label: string;
}

/** Lista los micrófonos disponibles (sin los pseudo-dispositivos "default"/"communications"). */
export async function listMicrophones(requestPermission = false): Promise<MicDeviceInfo[]> {
  if (!navigator.mediaDevices?.enumerateDevices) return [];
  const read = async (): Promise<MicDeviceInfo[]> => {
    const all = await navigator.mediaDevices.enumerateDevices();
    const seen = new Set<string>();
    const out: MicDeviceInfo[] = [];
    for (const device of all) {
      if (device.kind !== "audioinput") continue;
      if (!device.deviceId || device.deviceId === "default" || device.deviceId === "communications") {
        continue;
      }
      if (seen.has(device.deviceId)) continue;
      seen.add(device.deviceId);
      out.push({
        deviceId: device.deviceId,
        label: device.label || `Micrófono ${out.length + 1}`,
      });
    }
    return out;
  };
  let devices = await read();
  const hasLabels = devices.some((d) => !/^Micrófono \d+$/.test(d.label));
  if (requestPermission && !hasLabels) {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach((track) => track.stop());
    } catch {
      /* sin permiso o sin micrófono: se devuelve la lista sin etiquetas */
    }
    devices = await read();
  }
  return devices;
}

function baseAudioConstraints(config: MicConfig): MediaTrackConstraints {
  return {
    channelCount: 1,
    echoCancellation: config.echoCancellation !== false,
    noiseSuppression: config.noiseSuppression !== false,
    autoGainControl: config.autoGainControl !== false,
  };
}

/**
 * Abre el micrófono elegido. Si el dispositivo guardado ya no existe (p. ej. se
 * desconectó el set), intenta por etiqueta y, si no, cae al predeterminado del
 * sistema para que XARMAN siga escuchando con el micrófono integrado.
 */
export async function openMicStream(config: MicConfig): Promise<MediaStream> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error("Este entorno no permite acceder al micrófono.");
  }
  const base = baseAudioConstraints(config);
  const tryExact = async (deviceId: string): Promise<MediaStream | null> => {
    try {
      return await navigator.mediaDevices.getUserMedia({
        audio: { ...base, deviceId: { exact: deviceId } },
      });
    } catch {
      return null;
    }
  };
  if (config.deviceId) {
    const stream = await tryExact(config.deviceId);
    if (stream) return stream;
  }
  if (config.label) {
    try {
      const devices = await listMicrophones(false);
      const wanted = config.label.toLowerCase();
      const match =
        devices.find((d) => d.label === config.label) ??
        devices.find((d) => d.label.toLowerCase().includes(wanted)) ??
        devices.find((d) => wanted.includes(d.label.toLowerCase()));
      if (match) {
        const stream = await tryExact(match.deviceId);
        if (stream) return stream;
      }
    } catch {
      /* seguimos con el predeterminado */
    }
  }
  return navigator.mediaDevices.getUserMedia({ audio: base });
}

// ---------------------------------------------------------------------------
// Medidor de nivel en vivo para "Probar micrófono" en Ajustes
// ---------------------------------------------------------------------------

export interface MicLevelSample {
  rms: number;
  db: number;
  threshold: number;
  thresholdDb: number;
  noiseFloor: number;
  label: string;
}

export class MicMonitor {
  private stream: MediaStream | null = null;
  private ctx: AudioContext | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private analyser: AnalyserNode | null = null;
  private buffer: Float32Array<ArrayBuffer> | null = null;
  private timer: number | null = null;
  private noiseFloor = 0.012;
  private calibratedFrames = 0;
  private sensitivity = 5;
  private onSample: ((sample: MicLevelSample) => void) | null = null;
  /** Etiqueta real del micrófono que el navegador abrió. */
  label = "";

  async start(
    config: MicConfig,
    sensitivity: number,
    onSample: (sample: MicLevelSample) => void,
  ): Promise<void> {
    await this.stop();
    this.sensitivity = normalizeMicSensitivity(sensitivity);
    this.onSample = onSample;
    this.noiseFloor = 0.012;
    this.calibratedFrames = 0;
    const stream = await openMicStream(config);
    this.stream = stream;
    this.label = stream.getAudioTracks()[0]?.label || "";
    const AudioCtor: typeof AudioContext =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new AudioCtor();
    const source = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    analyser.smoothingTimeConstant = 0.4;
    source.connect(analyser);
    this.ctx = ctx;
    this.source = source;
    this.analyser = analyser;
    this.buffer = new Float32Array(analyser.fftSize);
    if (ctx.state === "suspended") {
      try {
        await ctx.resume();
      } catch {
        /* se reintentará con el gesto */
      }
    }
    this.timer = window.setInterval(() => this.sample(), 70);
  }

  setSensitivity(sensitivity: number): void {
    this.sensitivity = normalizeMicSensitivity(sensitivity);
  }

  private sample(): void {
    if (!this.analyser || !this.buffer) return;
    this.analyser.getFloatTimeDomainData(this.buffer);
    let sum = 0;
    for (let i = 0; i < this.buffer.length; i++) sum += this.buffer[i] * this.buffer[i];
    const rms = Math.sqrt(sum / this.buffer.length);
    // Mismo criterio de calibración que el VAD de VoiceCapture.
    if (this.calibratedFrames < 6) {
      this.calibratedFrames++;
      this.noiseFloor = Math.min(0.05, Math.max(0.006, this.noiseFloor * 0.6 + rms * 0.4));
    } else if (rms < 0.012) {
      this.noiseFloor = this.noiseFloor * 0.995 + rms * 0.005;
    }
    const threshold = vadThreshold(this.sensitivity, this.noiseFloor);
    this.onSample?.({
      rms,
      db: 20 * Math.log10(Math.max(rms, 1e-5)),
      threshold,
      thresholdDb: 20 * Math.log10(Math.max(threshold, 1e-5)),
      noiseFloor: this.noiseFloor,
      label: this.label,
    });
  }

  async stop(): Promise<void> {
    if (this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
    try {
      this.source?.disconnect();
    } catch {
      /* ignorar */
    }
    try {
      this.analyser?.disconnect();
    } catch {
      /* ignorar */
    }
    try {
      this.stream?.getTracks().forEach((track) => track.stop());
    } catch {
      /* ignorar */
    }
    const ctx = this.ctx;
    this.stream = null;
    this.ctx = null;
    this.source = null;
    this.analyser = null;
    this.buffer = null;
    this.onSample = null;
    if (ctx && ctx.state !== "closed") {
      try {
        await ctx.close();
      } catch {
        /* ignorar */
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Captura principal (push-to-talk + VAD con reconexión automática)
// ---------------------------------------------------------------------------

export interface VadCallbacks {
  onSpeechStart?: () => void;
  onSegment?: (wav: Blob) => void;
  /** Se dispara cuando hubo inicio de voz pero el segmento se descartó (ruido muy corto). */
  onSegmentDropped?: () => void;
  /** El micrófono se reconectó (cambio de dispositivo, set desconectado, etc.). */
  onStreamReset?: () => void;
}

export interface VadOptions {
  sensitivity?: number;
}

export class VoiceCapture {
  private stream: MediaStream | null = null;
  private ctx: AudioContext | null = null;
  private processor: ScriptProcessorNode | null = null;
  private sink: GainNode | null = null;

  private config: MicConfig = {};
  private appliedConfigKey = "";
  private sensitivity = 5;
  private generation = 0;
  private streamStale = false;
  private closed = false;
  private deviceListenerAttached = false;
  private reopenTimer: number | null = null;
  private reopenInFlight = false;
  private pendingReopen = false;
  private reconnectAttempts = 0;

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

  private isStreamLive(): boolean {
    if (!this.ctx || !this.stream || this.streamStale) return false;
    const track = this.stream.getAudioTracks()[0];
    return Boolean(track && track.readyState === "live" && !track.muted);
  }

  async ensureStarted(config?: MicConfig): Promise<void> {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("Este entorno no permite acceder al micrófono.");
    }
    const nextConfig = config ?? this.config;
    const key = micConfigKey(nextConfig);
    if (this.isStreamLive() && key === this.appliedConfigKey) {
      this.closed = false;
      this.config = { ...nextConfig };
      this.attachDeviceListener();
      if (this.ctx?.state === "suspended") {
        try {
          await this.ctx.resume();
        } catch {
          /* se reintentará con el próximo gesto */
        }
      }
      return;
    }
    this.closed = false;
    this.config = { ...nextConfig };
    this.clearReopenTimer();
    this.pendingReopen = false;
    this.attachDeviceListener();
    const gen = ++this.generation;
    await this.openAndAttach(gen);
  }

  private attachDeviceListener(): void {
    if (this.deviceListenerAttached) return;
    const md = navigator.mediaDevices;
    if (md && typeof md.addEventListener === "function") {
      md.addEventListener("devicechange", this.handleDeviceChange);
      this.deviceListenerAttached = true;
    }
  }

  private detachDeviceListener(): void {
    if (!this.deviceListenerAttached) return;
    try {
      navigator.mediaDevices?.removeEventListener?.("devicechange", this.handleDeviceChange);
    } catch {
      /* ignorar */
    }
    this.deviceListenerAttached = false;
  }

  private readonly handleDeviceChange = (): void => {
    // Se conectó/desconectó un dispositivo de audio: el stream actual puede quedar
    // apuntando a un set que ya no existe (o al anterior tras cambiar el predeterminado).
    this.streamStale = true;
    if (this.closed) return;
    if (!this.vadActive && !this.manualActive) return;
    this.scheduleReopen(500);
  };

  private clearReopenTimer(): void {
    if (this.reopenTimer !== null) {
      window.clearTimeout(this.reopenTimer);
      this.reopenTimer = null;
    }
  }

  private scheduleReopen(delayMs: number): void {
    if (this.closed) return;
    if (this.reopenInFlight) {
      this.pendingReopen = true;
      return;
    }
    this.clearReopenTimer();
    this.reopenTimer = window.setTimeout(() => {
      this.reopenTimer = null;
      void this.reopenStream();
    }, delayMs);
  }

  private async reopenStream(): Promise<void> {
    if (this.closed || (!this.vadActive && !this.manualActive)) return;
    if (this.reopenInFlight) {
      this.pendingReopen = true;
      return;
    }
    this.reopenInFlight = true;
    const gen = ++this.generation;
    try {
      await this.openAndAttach(gen);
      if (gen === this.generation && !this.closed && this.vadActive) {
        this.vadCallbacks.onStreamReset?.();
      }
    } catch {
      this.reconnectAttempts++;
      if (gen === this.generation && !this.closed && (this.vadActive || this.manualActive)) {
        this.scheduleReopen(Math.min(3000, 400 + this.reconnectAttempts * 500));
      }
    } finally {
      this.reopenInFlight = false;
      if (this.pendingReopen) {
        this.pendingReopen = false;
        if (!this.closed && (this.vadActive || this.manualActive)) {
          this.scheduleReopen(150);
        }
      }
    }
  }

  private async openAndAttach(gen: number): Promise<void> {
    // Primero abrimos el nuevo stream; si falla, el anterior sigue intacto.
    const stream = await openMicStream(this.config);
    if (gen !== this.generation || this.closed) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
    await this.teardownAudio();
    if (gen !== this.generation || this.closed) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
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

    const track = stream.getAudioTracks()[0];
    if (track) {
      track.onended = () => {
        if (this.stream !== stream) return;
        this.streamStale = true;
        if (this.vadActive || this.manualActive) this.scheduleReopen(250);
      };
      track.onmute = () => {
        if (this.stream !== stream) return;
        this.streamStale = true;
        if (this.vadActive || this.manualActive) this.scheduleReopen(450);
      };
    }

    this.stream = stream;
    this.ctx = ctx;
    this.processor = processor;
    this.sink = sink;
    this.streamStale = false;
    this.appliedConfigKey = micConfigKey(this.config);
    this.reconnectAttempts = 0;
    if (this.vadActive) this.resetVad();

    if (ctx.state === "suspended") {
      try {
        await ctx.resume();
      } catch {
        /* se reintentará con un clic/tecla */
      }
    }
    if (this.ctx === ctx && this.streamStale) {
      // El dispositivo desapareció justo mientras abríamos: reintentamos.
      this.scheduleReopen(250);
    }
  }

  private async teardownAudio(): Promise<void> {
    const processor = this.processor;
    const sink = this.sink;
    const stream = this.stream;
    const ctx = this.ctx;
    this.processor = null;
    this.sink = null;
    this.stream = null;
    this.ctx = null;
    this.appliedConfigKey = "";
    try {
      processor?.disconnect();
    } catch {
      /* ignorar */
    }
    try {
      sink?.disconnect();
    } catch {
      /* ignorar */
    }
    try {
      stream?.getTracks().forEach((track) => {
        track.onended = null;
        track.onmute = null;
        track.stop();
      });
    } catch {
      /* ignorar */
    }
    if (ctx && ctx.state !== "closed") {
      try {
        await ctx.close();
      } catch {
        /* ignorar */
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

  startVad(callbacks: VadCallbacks, options?: VadOptions): void {
    this.vadCallbacks = callbacks;
    this.vadActive = true;
    this.sensitivity = normalizeMicSensitivity(options?.sensitivity ?? 5);
    this.resetVad();
  }

  stopVad(): void {
    this.vadActive = false;
    this.vadCallbacks = {};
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
    const threshold = vadThreshold(this.sensitivity, this.noiseFloor);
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
    this.closed = true;
    this.generation++;
    this.clearReopenTimer();
    this.pendingReopen = false;
    this.detachDeviceListener();
    this.vadActive = false;
    this.vadCallbacks = {};
    this.manualActive = false;
    this.manualChunks = [];
    this.resetVad();
    this.appliedConfigKey = "";
    await this.teardownAudio();
  }
}
