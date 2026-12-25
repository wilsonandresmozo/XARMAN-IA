import { useEffect, useRef, useState } from "react";
import {
  Brain,
  Check,
  Cpu,
  Fingerprint,
  KeyRound,
  Loader2,
  Mic,
  RefreshCw,
  Save,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Square,
  Trash2,
  Volume2,
  X,
} from "lucide-react";
import { api, errorMessage } from "../lib/api";
import { blobToBase64, playAudioBase64, type PlaybackHandle } from "../lib/audio";
import {
  MicMonitor,
  VoiceCapture,
  listMicrophones,
  micConfigFrom,
  type MicDeviceInfo,
  type MicLevelSample,
} from "../lib/voiceCapture";
import type {
  AppSettings,
  AuditEntry,
  MemoryData,
  ProviderId,
  RemoteInfo,
  SettingsView,
} from "../lib/types";

export type SettingsTab = "settings" | "audit" | "memory";

interface Props {
  open: boolean;
  initialTab?: SettingsTab;
  view: SettingsView;
  onClose: () => void;
  onRefresh: () => Promise<void>;
  onToast: (message: string) => void;
}

const SPEAKER_PHRASES = [
  "Hola Xarman, soy yo. Abre el navegador, por favor.",
  "Pon música en YouTube y dime qué hora es.",
  "Revisa qué ventanas tengo abiertas en este momento.",
];

function sensitivityLabel(value: number): string {
  if (value <= 3) return "baja, solo voz cercana";
  if (value <= 6) return "equilibrada";
  return "alta, voz suave o lejos";
}

const VOICES: Array<{ id: string; label: string }> = [
  { id: "onyx", label: "Onyx — masculina, profunda (recomendada)" },
  { id: "ash", label: "Ash — masculina, clara" },
  { id: "echo", label: "Echo — masculina, cálida" },
  { id: "fable", label: "Fable — narrador" },
  { id: "alloy", label: "Alloy — neutra" },
  { id: "nova", label: "Nova — femenina, brillante" },
  { id: "shimmer", label: "Shimmer — femenina, suave" },
];

const DECISION_LABELS: Record<string, string> = {
  auto: "automática",
  autonomous: "autónoma",
  session_allow: "sesión",
  allow_once: "permitida",
  allow_always: "siempre (sesión)",
  denied: "denegada",
  timeout: "expirada",
};

export default function SettingsModal({
  open,
  initialTab = "settings",
  view,
  onClose,
  onRefresh,
  onToast,
}: Props) {
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  const [draft, setDraft] = useState<AppSettings>(view.settings);
  const [saving, setSaving] = useState(false);
  const [keyInputs, setKeyInputs] = useState<Record<ProviderId, string>>({
    openai: "",
    opencode_go: "",
    opencode: "",
    custom: "",
  });
  const [keyBusy, setKeyBusy] = useState<ProviderId | null>(null);
  const [audit, setAudit] = useState<AuditEntry[]>([]);
  const [memory, setMemory] = useState<MemoryData>({ facts: {} });
  const [loadingTab, setLoadingTab] = useState(false);
  const previewAudioRef = useRef<PlaybackHandle | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);

  // Identificación de voz (huella local)
  const [speakerBusy, setSpeakerBusy] = useState(false);
  const [speakerError, setSpeakerError] = useState<string | null>(null);
  const [enrolling, setEnrolling] = useState(false);
  const [enrollSamples, setEnrollSamples] = useState<string[]>([]);
  const [sampleRecording, setSampleRecording] = useState<"enroll" | "test" | null>(null);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const [testResult, setTestResult] = useState<{
    matched: boolean;
    similarity: number;
  } | null>(null);
  const enrollSamplesRef = useRef<string[]>([]);
  const sampleRecordingRef = useRef<"enroll" | "test" | null>(null);
  const speakerCaptureRef = useRef<VoiceCapture | null>(null);
  const speakerTimerRef = useRef<number | null>(null);
  const speakerAutoStopRef = useRef<number | null>(null);

  // Micrófono: dispositivos, prueba de nivel y configuración
  const [micDevices, setMicDevices] = useState<MicDeviceInfo[]>([]);
  const [micDevicesLoading, setMicDevicesLoading] = useState(false);
  const [micTesting, setMicTesting] = useState(false);
  const [micTestBusy, setMicTestBusy] = useState(false);
  const [micSample, setMicSample] = useState<MicLevelSample | null>(null);
  const [micTestLabel, setMicTestLabel] = useState("");
  const [micTestError, setMicTestError] = useState<string | null>(null);
  const micMonitorRef = useRef<MicMonitor | null>(null);

  // Control remoto desde el celular
  const [remoteInfo, setRemoteInfo] = useState<RemoteInfo | null>(null);
  const [remoteLoading, setRemoteLoading] = useState(false);
  const [remoteError, setRemoteError] = useState<string | null>(null);
  const [remoteBusy, setRemoteBusy] = useState(false);
  const [guardianTesting, setGuardianTesting] = useState(false);

  useEffect(() => {
    if (!open) {
      previewAudioRef.current?.stop();
      previewAudioRef.current = null;
      setPreviewBusy(false);
    }
  }, [open]);

  useEffect(
    () => () => {
      previewAudioRef.current?.stop();
    },
    [],
  );

  // Limpia cualquier grabación de voz al cerrar el modal o cambiar de pestaña.
  useEffect(() => {
    return () => {
      if (speakerTimerRef.current) window.clearInterval(speakerTimerRef.current);
      if (speakerAutoStopRef.current) window.clearTimeout(speakerAutoStopRef.current);
      speakerTimerRef.current = null;
      speakerAutoStopRef.current = null;
      sampleRecordingRef.current = null;
      const cap = speakerCaptureRef.current;
      speakerCaptureRef.current = null;
      if (cap) void cap.close();
      setSampleRecording(null);
      setRecordSeconds(0);
      const monitor = micMonitorRef.current;
      micMonitorRef.current = null;
      if (monitor) void monitor.stop();
      setMicTesting(false);
      setMicSample(null);
      setMicTestError(null);
      setMicTestLabel("");
    };
  }, [open, tab]);

  // Lista de micrófonos disponibles (se actualiza al conectar/quitar dispositivos).
  useEffect(() => {
    if (!open || tab !== "settings") return;
    let cancelled = false;
    const load = async (requestPermission: boolean) => {
      setMicDevicesLoading(true);
      try {
        const devices = await listMicrophones(requestPermission);
        if (!cancelled) setMicDevices(devices);
      } catch {
        if (!cancelled) setMicDevices([]);
      } finally {
        if (!cancelled) setMicDevicesLoading(false);
      }
    };
    void load(true);
    const onChange = () => void load(false);
    navigator.mediaDevices?.addEventListener?.("devicechange", onChange);
    return () => {
      cancelled = true;
      navigator.mediaDevices?.removeEventListener?.("devicechange", onChange);
    };
  }, [open, tab]);

  // Si el deviceId guardado cambió pero la etiqueta coincide, actualizamos el id.
  useEffect(() => {
    if (!open || tab !== "settings" || micDevices.length === 0) return;
    setDraft((d) => {
      const savedId = d.mic_device_id?.trim() ?? "";
      if (!savedId || micDevices.some((m) => m.deviceId === savedId)) return d;
      const savedLabel = d.mic_device_label?.trim() ?? "";
      if (!savedLabel) return d;
      const wanted = savedLabel.toLowerCase();
      const match =
        micDevices.find((m) => m.label === savedLabel) ??
        micDevices.find((m) => m.label.toLowerCase().includes(wanted)) ??
        micDevices.find((m) => wanted.includes(m.label.toLowerCase()));
      return match ? { ...d, mic_device_id: match.deviceId, mic_device_label: match.label } : d;
    });
  }, [open, tab, micDevices]);

  // Estado del servidor de control remoto (QR, código, celulares emparejados)
  useEffect(() => {
    if (!open || tab !== "settings" || !view.settings.remote_enabled) {
      if (!open) setRemoteInfo(null);
      return;
    }
    let cancelled = false;
    const load = async (silent: boolean) => {
      if (!silent) setRemoteLoading(true);
      try {
        const info = await api.getRemoteInfo();
        if (!cancelled) {
          setRemoteInfo(info);
          setRemoteError(null);
        }
      } catch (e) {
        if (!cancelled && !silent) setRemoteError(errorMessage(e));
      } finally {
        if (!cancelled && !silent) setRemoteLoading(false);
      }
    };
    void load(false);
    const timer = window.setInterval(() => void load(true), 4000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [open, tab, view.settings.remote_enabled]);

  async function handleTestGuardian() {
    setGuardianTesting(true);
    try {
      await api.testGuardianAlarm();
      onToast("Alarma del guardián lanzada (mira la esfera roja y escucha la voz).");
    } catch (e) {
      onToast(errorMessage(e));
    } finally {
      window.setTimeout(() => setGuardianTesting(false), 1200);
    }
  }

  async function refreshRemoteInfo() {
    try {
      setRemoteInfo(await api.getRemoteInfo());
      setRemoteError(null);
    } catch (e) {
      setRemoteError(errorMessage(e));
    }
  }

  async function handleNewRemoteCode() {
    setRemoteBusy(true);
    try {
      setRemoteInfo(await api.newRemoteCode());
      onToast("Código de emparejamiento nuevo generado.");
    } catch (e) {
      onToast(errorMessage(e));
    } finally {
      setRemoteBusy(false);
    }
  }

  async function handleDeleteRemoteDevice(id: string) {
    if (!window.confirm("¿Desemparejar este celular? Tendrás que volver a escribir el código.")) {
      return;
    }
    setRemoteBusy(true);
    try {
      setRemoteInfo(await api.deleteRemoteDevice(id));
      onToast("Celular desemparejado.");
    } catch (e) {
      onToast(errorMessage(e));
    } finally {
      setRemoteBusy(false);
    }
  }

  async function handleAllowFirewall() {
    setRemoteBusy(true);
    try {
      const res = await api.allowRemoteFirewall();
      if (res.ok) onToast("Firewall: XARMAN permitido en la red local ✓");
      else onToast(res.error || "No se pudo modificar el Firewall de Windows.");
    } catch (e) {
      onToast(errorMessage(e));
    } finally {
      setRemoteBusy(false);
    }
  }

  async function refreshMicDevices(requestPermission = false) {
    setMicDevicesLoading(true);
    try {
      setMicDevices(await listMicrophones(requestPermission));
    } catch {
      setMicDevices([]);
    } finally {
      setMicDevicesLoading(false);
    }
  }

  async function startMicTest() {
    if (micTesting || micTestBusy || sampleRecordingRef.current || speakerBusy) return;
    setMicTestBusy(true);
    setMicTestError(null);
    setMicSample(null);
    setMicTestLabel("");
    const monitor = new MicMonitor();
    try {
      micMonitorRef.current = monitor;
      await monitor.start(micConfigFrom(draft), draft.mic_sensitivity, (sample) => {
        setMicSample(sample);
      });
      if (micMonitorRef.current !== monitor) {
        // Se cerró el modal o se canceló mientras abría.
        void monitor.stop();
        return;
      }
      setMicTestLabel(monitor.label);
      setMicTesting(true);
    } catch {
      if (micMonitorRef.current === monitor) micMonitorRef.current = null;
      void monitor.stop();
      setMicTestError(
        "No se pudo abrir el micrófono. Revisa que esté conectado y que Edge/Windows tengan permiso de micrófono.",
      );
    } finally {
      setMicTestBusy(false);
    }
  }

  async function stopMicTest() {
    const monitor = micMonitorRef.current;
    micMonitorRef.current = null;
    setMicTesting(false);
    setMicSample(null);
    if (monitor) await monitor.stop();
  }

  function clearSpeakerTimers() {
    if (speakerTimerRef.current) window.clearInterval(speakerTimerRef.current);
    if (speakerAutoStopRef.current) window.clearTimeout(speakerAutoStopRef.current);
    speakerTimerRef.current = null;
    speakerAutoStopRef.current = null;
  }

  async function startSampleRecording(mode: "enroll" | "test") {
    if (speakerBusy || sampleRecordingRef.current || micTesting) return;
    setSpeakerError(null);
    setTestResult(null);
    try {
      const capture = new VoiceCapture();
      await capture.ensureStarted(micConfigFrom(draft));
      speakerCaptureRef.current = capture;
      capture.startManual();
      sampleRecordingRef.current = mode;
      setSampleRecording(mode);
      setRecordSeconds(0);
      clearSpeakerTimers();
      speakerTimerRef.current = window.setInterval(() => setRecordSeconds((s) => s + 1), 1000);
      speakerAutoStopRef.current = window.setTimeout(() => {
        void finishSampleRecording();
      }, 8000);
    } catch {
      const cap = speakerCaptureRef.current;
      speakerCaptureRef.current = null;
      if (cap) void cap.close();
      setSpeakerError(
        "No se pudo acceder al micrófono. Revisa los permisos de micrófono en Edge/Windows.",
      );
    }
  }

  async function finishSampleRecording() {
    const mode = sampleRecordingRef.current;
    if (!mode) return;
    sampleRecordingRef.current = null;
    setSampleRecording(null);
    clearSpeakerTimers();
    const capture = speakerCaptureRef.current;
    speakerCaptureRef.current = null;
    if (!capture) return;
    const wav = capture.stopManual();
    void capture.close();
    if (!wav) {
      setSpeakerError("La grabación fue demasiado corta. Inténtalo de nuevo.");
      return;
    }
    const seconds = (wav.size - 44) / 2 / 16000;
    if (seconds < 0.7) {
      setSpeakerError("La muestra es muy corta. Habla al menos un segundo claro.");
      return;
    }
    setSpeakerBusy(true);
    try {
      const base64 = await blobToBase64(wav);
      if (mode === "test") {
        const check = await api.verifySpeaker(base64);
        if (!check.available) {
          setSpeakerError(
            "Activa «Obedecer solo a mi voz» y pulsa Guardar ajustes antes de probar la identificación.",
          );
        } else {
          setTestResult({
            matched: check.matched === true,
            similarity: Number(check.similarity ?? 0),
          });
        }
      } else {
        const next = [...enrollSamplesRef.current, base64];
        enrollSamplesRef.current = next;
        setEnrollSamples(next);
        setSpeakerBusy(false);
        if (next.length >= SPEAKER_PHRASES.length) {
          await submitEnrollment(next);
        }
        return;
      }
    } catch (e) {
      setSpeakerError(errorMessage(e));
    } finally {
      setSpeakerBusy(false);
    }
  }

  async function submitEnrollment(samples: string[]) {
    setSpeakerBusy(true);
    setSpeakerError(null);
    try {
      const { speaker } = await api.enrollSpeaker(samples);
      if (!speaker.enrolled) throw new Error("No se pudo guardar la huella de voz.");
      enrollSamplesRef.current = [];
      setEnrollSamples([]);
      setEnrolling(false);
      await onRefresh();
      onToast("Huella de voz registrada. XARMAN solo obedecerá a tu voz ✓");
    } catch (e) {
      setSpeakerError(errorMessage(e));
    } finally {
      setSpeakerBusy(false);
    }
  }

  function startEnrollment() {
    setSpeakerError(null);
    setTestResult(null);
    enrollSamplesRef.current = [];
    setEnrollSamples([]);
    setEnrolling(true);
  }

  function cancelEnrollment() {
    if (sampleRecordingRef.current === "enroll") {
      sampleRecordingRef.current = null;
      setSampleRecording(null);
      clearSpeakerTimers();
      const cap = speakerCaptureRef.current;
      speakerCaptureRef.current = null;
      if (cap) {
        cap.stopManual();
        void cap.close();
      }
    }
    enrollSamplesRef.current = [];
    setEnrollSamples([]);
    setEnrolling(false);
    setSpeakerError(null);
  }

  async function handleDeleteSpeaker() {
    if (!window.confirm("¿Borrar tu huella de voz? XARMAN dejará de verificar quién habla.")) {
      return;
    }
    setSpeakerBusy(true);
    setSpeakerError(null);
    try {
      await api.deleteSpeaker();
      setEnrolling(false);
      setTestResult(null);
      enrollSamplesRef.current = [];
      setEnrollSamples([]);
      await onRefresh();
      onToast("Huella de voz eliminada.");
    } catch (e) {
      setSpeakerError(errorMessage(e));
    } finally {
      setSpeakerBusy(false);
    }
  }

  async function handlePreviewVoice() {
    previewAudioRef.current?.stop();
    previewAudioRef.current = null;
    setPreviewBusy(true);
    try {
      const speech = await api.synthesizeSpeech(
        "Hola señor, soy Xarman, su asistente personal. ¿En qué puedo ayudarle hoy?",
        draft.local_tts_voice,
      );
      previewAudioRef.current = playAudioBase64(speech.audio_base64, speech.mime, () => {
        previewAudioRef.current = null;
        setPreviewBusy(false);
      });
    } catch (error) {
      onToast(errorMessage(error));
      setPreviewBusy(false);
    }
  }

  useEffect(() => {
    if (open) {
      setDraft(view.settings);
      setTab(initialTab);
      setKeyInputs({ openai: "", opencode_go: "", opencode: "", custom: "" });
      setEnrolling(false);
      setEnrollSamples([]);
      enrollSamplesRef.current = [];
      setSampleRecording(null);
      setRecordSeconds(0);
      setSpeakerError(null);
      setTestResult(null);
      const monitor = micMonitorRef.current;
      micMonitorRef.current = null;
      if (monitor) void monitor.stop();
      setMicTesting(false);
      setMicSample(null);
      setMicTestError(null);
      setMicTestLabel("");
    }
  }, [open, initialTab, view.settings]);

  useEffect(() => {
    if (!open) return;
    if (tab === "audit") {
      setLoadingTab(true);
      api
        .getAuditLog(150)
        .then(setAudit)
        .catch((e) => onToast(errorMessage(e)))
        .finally(() => setLoadingTab(false));
    } else if (tab === "memory") {
      setLoadingTab(true);
      api
        .getMemory()
        .then(setMemory)
        .catch((e) => onToast(errorMessage(e)))
        .finally(() => setLoadingTab(false));
    }
  }, [open, tab]);

  useEffect(() => {
    if (!open) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const preset = view.providers.find((p) => p.id === draft.provider);
  const micDb = micSample ? Math.max(-60, Math.min(0, micSample.db)) : -60;
  const micMeterPct = micSample ? Math.max(0, Math.min(100, ((micDb + 60) / 60) * 100)) : 0;
  const micThresholdPct = micSample
    ? Math.max(0, Math.min(100, ((Math.max(-60, Math.min(0, micSample.thresholdDb)) + 60) / 60) * 100))
    : 0;
  const micVoiceDetected = Boolean(micSample && micSample.rms > micSample.threshold);

  function selectProvider(id: ProviderId) {
    const next = view.providers.find((p) => p.id === id);
    setDraft((d) => ({
      ...d,
      provider: id,
      model: id === "custom" ? d.model : (next?.default_model ?? d.model),
    }));
  }

  async function handleSaveKey(provider: ProviderId) {
    const value = keyInputs[provider]?.trim();
    if (!value) {
      onToast("Pega primero la API key.");
      return;
    }
    setKeyBusy(provider);
    try {
      await api.setSecret(provider, value);
      setKeyInputs((k) => ({ ...k, [provider]: "" }));
      await onRefresh();
      onToast("Clave guardada y cifrada con DPAPI ✓");
    } catch (e) {
      onToast(errorMessage(e));
    } finally {
      setKeyBusy(null);
    }
  }

  async function handleRemoveKey(provider: ProviderId) {
    const label = view.providers.find((p) => p.id === provider)?.label ?? provider;
    if (!window.confirm(`¿Eliminar la API key guardada de ${label}?`)) return;
    setKeyBusy(provider);
    try {
      await api.removeSecret(provider);
      await onRefresh();
      onToast("Clave eliminada.");
    } catch (e) {
      onToast(errorMessage(e));
    } finally {
      setKeyBusy(null);
    }
  }

  async function handleSaveSettings() {
    setSaving(true);
    try {
      const saved = await api.saveSettings(draft);
      setDraft(saved);
      await onRefresh();
      onToast("Ajustes guardados ✓");
    } catch (e) {
      onToast(errorMessage(e));
    } finally {
      setSaving(false);
    }
  }

  async function refreshAudit() {
    setLoadingTab(true);
    try {
      setAudit(await api.getAuditLog(150));
    } catch (e) {
      onToast(errorMessage(e));
    } finally {
      setLoadingTab(false);
    }
  }

  async function handleDeleteFact(category: string, key: string) {
    try {
      const next = await api.deleteMemoryFact(category, key);
      setMemory(next);
      onToast("Recuerdo eliminado.");
    } catch (e) {
      onToast(errorMessage(e));
    }
  }

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal settings-modal" role="dialog" aria-modal="true">
        <header className="settings-head">
          <div className="settings-tabs">
            <button
              type="button"
              className={`tab-btn ${tab === "settings" ? "active" : ""}`}
              onClick={() => setTab("settings")}
            >
              <Cpu size={15} /> Ajustes
            </button>
            <button
              type="button"
              className={`tab-btn ${tab === "audit" ? "active" : ""}`}
              onClick={() => setTab("audit")}
            >
              <ShieldCheck size={15} /> Auditoría
            </button>
            <button
              type="button"
              className={`tab-btn ${tab === "memory" ? "active" : ""}`}
              onClick={() => setTab("memory")}
            >
              <Brain size={15} /> Memoria
            </button>
          </div>
          <div className="settings-head-right">
            <span className="version-chip">v{view.app_version}</span>
            <button type="button" className="icon-btn" onClick={onClose} aria-label="Cerrar">
              <X size={18} />
            </button>
          </div>
        </header>

        <div className="settings-body">
          {tab === "settings" && (
            <div className="settings-grid">
              <section className="settings-card span-2">
                <div className="card-title">
                  <Sparkles size={16} /> Modelo y proveedor
                </div>
                <div className="provider-options">
                  {view.providers.map((p) => (
                    <button
                      type="button"
                      key={p.id}
                      className={`provider-option ${draft.provider === p.id ? "active" : ""}`}
                      onClick={() => selectProvider(p.id)}
                    >
                      <span className="provider-name">
                        {p.label}
                        {view.secrets[p.id] && (
                          <span className="mini-badge ok">
                            <Check size={11} /> clave
                          </span>
                        )}
                      </span>
                      <span className="provider-notes">{p.notes}</span>
                    </button>
                  ))}
                </div>
                <div className="field-row">
                  <label className="field grow">
                    <span>Modelo</span>
                    <input
                      list="model-suggestions"
                      value={draft.model}
                      onChange={(e) => setDraft({ ...draft, model: e.target.value })}
                      placeholder={preset?.default_model || "nombre-del-modelo"}
                      spellCheck={false}
                    />
                    <datalist id="model-suggestions">
                      {preset?.suggested_models.map((m) => (
                        <option key={m} value={m} />
                      ))}
                    </datalist>
                  </label>
                  {draft.provider === "custom" && (
                    <label className="field grow">
                      <span>URL base (compatible OpenAI)</span>
                      <input
                        value={draft.custom_base_url}
                        onChange={(e) =>
                          setDraft({ ...draft, custom_base_url: e.target.value })
                        }
                        placeholder="http://localhost:11434/v1"
                        spellCheck={false}
                      />
                    </label>
                  )}
                </div>
              </section>

              <section className="settings-card span-2">
                <div className="card-title">
                  <KeyRound size={16} /> Claves API (cifradas con DPAPI de Windows)
                </div>
                <p className="card-hint">
                  Las claves se guardan cifradas en tu equipo y nunca se muestran de vuelta ni se
                  suben al repositorio. Cada fila tiene su propio botón Guardar. La misma clave de
                  OpenCode (<code>oc_sk_...</code>) sirve para <strong>OpenCode Go</strong> y{" "}
                  <strong>OpenCode Zen</strong>; las de OpenAI empiezan por <code>sk-</code>{" "}
                  (opcional: activa la voz premium de OpenAI; sin ella se dicta con Whisper local
                  y se habla con la voz local de Windows/Edge).
                </p>
                <div className="secret-rows">
                  {view.providers
                    .filter(
                      (p, index, arr) =>
                        arr.findIndex((x) => x.secret_name === p.secret_name) === index,
                    )
                    .map((p) => (
                    <div className="secret-row" key={p.id}>
                      <div className="secret-meta">
                        <span className="secret-name">
                          {p.secret_name === "opencode_api_key"
                            ? "OpenCode (Go / Zen)"
                            : p.label}
                        </span>
                        <span className={`status-pill ${view.secrets[p.id] ? "ok" : "off"}`}>
                          {view.secrets[p.id] ? "Guardada" : "No configurada"}
                        </span>
                      </div>
                      <div className="secret-controls">
                        <input
                          type="password"
                          autoComplete="off"
                          value={keyInputs[p.id]}
                          onChange={(e) =>
                            setKeyInputs((k) => ({ ...k, [p.id]: e.target.value }))
                          }
                          placeholder={
                            view.secrets[p.id]
                              ? "Pega una clave nueva para reemplazarla…"
                              : p.id === "openai"
                                ? "Pega tu API key de OpenAI (sk-...)"
                                : p.secret_name === "opencode_api_key"
                                  ? "Pega tu API key de OpenCode (oc_sk_...)"
                                  : "Pega tu API key…"
                          }
                          spellCheck={false}
                        />
                        <button
                          type="button"
                          className="btn small primary"
                          disabled={keyBusy === p.id || !keyInputs[p.id]?.trim()}
                          onClick={() => void handleSaveKey(p.id)}
                        >
                          {keyBusy === p.id ? (
                            <Loader2 size={14} className="spin" />
                          ) : (
                            <Save size={14} />
                          )}{" "}
                          Guardar
                        </button>
                        {view.secrets[p.id] && (
                          <button
                            type="button"
                            className="btn small ghost danger-text"
                            disabled={keyBusy === p.id}
                            onClick={() => void handleRemoveKey(p.id)}
                            title="Eliminar clave"
                          >
                            <Trash2 size={14} />
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </section>

              <section className="settings-card">
                <div className="card-title">
                  <Volume2 size={16} /> Voz
                </div>
                <label className="toggle-row">
                  <input
                    type="checkbox"
                    checked={draft.voice_enabled}
                    onChange={(e) => setDraft({ ...draft, voice_enabled: e.target.checked })}
                  />
                  <span>
                    <strong>Voz activada</strong>
                    <small>
                      Dictado y respuestas habladas. Con clave de OpenAI usa su voz premium; sin
                      ella habla con la voz neuronal de Microsoft (Jorge) o la alternativa local
                      Piper/Windows, y dicta con Whisper local.
                    </small>
                  </span>
                </label>
                <label className="field">
                  <span>Voz de Xarman (OpenAI; sin clave se elige voz local)</span>
                  <select
                    value={draft.voice_name}
                    onChange={(e) => setDraft({ ...draft, voice_name: e.target.value })}
                  >
                    {VOICES.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.label}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="field-row">
                  <label className="field grow">
                    <span>Modelo STT (OpenAI)</span>
                    <input
                      value={draft.stt_model}
                      onChange={(e) => setDraft({ ...draft, stt_model: e.target.value })}
                      spellCheck={false}
                    />
                  </label>
                  <label className="field grow">
                    <span>Modelo TTS (OpenAI)</span>
                    <input
                      value={draft.tts_model}
                      onChange={(e) => setDraft({ ...draft, tts_model: e.target.value })}
                      spellCheck={false}
                    />
                  </label>
                  <label className="field" style={{ flex: "0 0 150px" }}>
                    <span>Whisper local</span>
                    <select
                      value={draft.local_stt_model}
                      onChange={(e) =>
                        setDraft({ ...draft, local_stt_model: e.target.value })
                      }
                    >
                      <option value="tiny">tiny (muy rápido, menos preciso)</option>
                      <option value="base">base (recomendado: rápido)</option>
                      <option value="small">small (más preciso, más lento)</option>
                      <option value="medium">medium (muy preciso, lento)</option>
                    </select>
                  </label>
                </div>
                <div className="field-row" style={{ alignItems: "flex-end" }}>
                  <label className="field grow">
                    <span>Voz local sin OpenAI (cuando no hay clave)</span>
                    <select
                      value={draft.local_tts_voice}
                      onChange={(e) =>
                        setDraft({ ...draft, local_tts_voice: e.target.value })
                      }
                    >
                      <option value="es-MX-JorgeNeural">Jorge · México (Microsoft, recomendada)</option>
                      <option value="es-CO-GonzaloNeural">Gonzalo · Colombia (Microsoft)</option>
                      <option value="es-ES-AlvaroNeural">Álvaro · España (Microsoft, más grave)</option>
                      <option value="es-US-AlonsoNeural">Alonso · EE. UU. (Microsoft)</option>
                      <option value="es-AR-TomasNeural">Tomás · Argentina (Microsoft)</option>
                      <option value="es-CL-LorenzoNeural">Lorenzo · Chile (Microsoft)</option>
                      <option value="es-PE-AlexNeural">Alex · Perú (Microsoft)</option>
                      <option value="es-CR-JuanNeural">Juan · Costa Rica (Microsoft)</option>
                      <option value="es_MX-ald-medium">Piper · Aldo — local sin internet</option>
                      <option value="windows">Microsoft David — voz de Windows (SAPI)</option>
                    </select>
                  </label>
                  <button
                    type="button"
                    className="btn small secondary"
                    onClick={() => void handlePreviewVoice()}
                    disabled={previewBusy}
                  >
                    <Volume2 size={14} /> {previewBusy ? "Generando…" : "Probar voz"}
                  </button>
                </div>
                <p className="card-hint">
                  Las voces de Microsoft (Jorge, Gonzalo…) necesitan internet y no usan claves.
                  Piper y Windows funcionan sin conexión como respaldo automático.
                </p>
              </section>

              <section className="settings-card">
                <div className="card-title">
                  <Fingerprint size={16} /> Identificación de voz (solo tú)
                </div>
                <div className="secret-meta">
                  <span className="secret-name">Huella de voz local</span>
                  <span className={`status-pill ${view.speaker.enrolled ? "ok" : "off"}`}>
                    {view.speaker.enrolled
                      ? `Registrada (${view.speaker.samples} muestras)`
                      : "Sin registrar"}
                  </span>
                </div>
                <label className="toggle-row">
                  <input
                    type="checkbox"
                    checked={Boolean(view.speaker.enrolled && draft.speaker_id_enabled)}
                    disabled={!view.speaker.enrolled || speakerBusy}
                    onChange={(e) =>
                      setDraft({ ...draft, speaker_id_enabled: e.target.checked })
                    }
                  />
                  <span>
                    <strong>Obedecer solo a mi voz</strong>
                    <small>
                      En manos libres XARMAN compara cada frase con tu huella de voz. La TV o tu
                      esposa se ignoran en silencio, aunque digan «{draft.wake_word || "Xarman"}».
                      El micrófono manual (botón o Ctrl+Espacio) sigue funcionando siempre.
                    </small>
                  </span>
                </label>
                {view.speaker.enrolled && (
                  <label className="field">
                    <span>
                      Similitud mínima para aceptar tu voz:{" "}
                      {Math.round((draft.speaker_threshold ?? 0.55) * 100)} %
                    </span>
                    <input
                      type="range"
                      min={0.35}
                      max={0.8}
                      step={0.01}
                      value={draft.speaker_threshold ?? 0.55}
                      onChange={(e) =>
                        setDraft({ ...draft, speaker_threshold: Number(e.target.value) })
                      }
                    />
                  </label>
                )}
                <p className="card-hint">
                  100 % local, sin internet: modelo CAM++ (27 MB) con ONNX Runtime. Más alto = más
                  estricto (puede pedirte repetir frases cortas); 55 % es un buen equilibrio.
                  Recuerda pulsar «Guardar ajustes» si cambias el interruptor o la similitud.
                </p>

                {!enrolling && (
                  <div className="field-row" style={{ alignItems: "center" }}>
                    {!view.speaker.enrolled ? (
                      <button
                        type="button"
                        className="btn small primary"
                        disabled={speakerBusy}
                        onClick={startEnrollment}
                      >
                        <Mic size={14} /> Registrar mi voz
                      </button>
                    ) : (
                      <>
                        <button
                          type="button"
                          className={`btn small ${sampleRecording === "test" ? "danger" : "secondary"}`}
                          disabled={
                            speakerBusy ||
                            micTesting ||
                            (Boolean(sampleRecording) && sampleRecording !== "test")
                          }
                          onClick={() =>
                            sampleRecording === "test"
                              ? void finishSampleRecording()
                              : void startSampleRecording("test")
                          }
                        >
                          {sampleRecording === "test" ? (
                            <>
                              <Square size={14} /> Detener prueba ({recordSeconds} s)
                            </>
                          ) : (
                            <>
                              <Mic size={14} /> Probar identificación
                            </>
                          )}
                        </button>
                        <button
                          type="button"
                          className="btn small ghost"
                          disabled={speakerBusy || micTesting || Boolean(sampleRecording)}
                          onClick={startEnrollment}
                        >
                          Volver a registrar
                        </button>
                        <button
                          type="button"
                          className="btn small ghost danger-text"
                          disabled={speakerBusy || micTesting || Boolean(sampleRecording)}
                          onClick={() => void handleDeleteSpeaker()}
                          title="Borrar huella de voz"
                        >
                          <Trash2 size={14} />
                        </button>
                      </>
                    )}
                  </div>
                )}

                {enrolling && (
                  <div className="secret-row">
                    <div className="secret-meta">
                      <span className="secret-name">
                        Registrar mi voz · muestra{" "}
                        {Math.min(enrollSamples.length + 1, SPEAKER_PHRASES.length)} de{" "}
                        {SPEAKER_PHRASES.length}
                      </span>
                      <span className="status-pill off">
                        {enrollSamples.length}/{SPEAKER_PHRASES.length}
                      </span>
                    </div>
                    <p className="card-hint">
                      {enrollSamples.length >= SPEAKER_PHRASES.length
                        ? "Las 3 muestras están listas. Reintenta guardarlas o grábala de nuevo."
                        : `Lee en voz alta, con tu tono normal: «${SPEAKER_PHRASES[enrollSamples.length]}»`}
                    </p>
                    <div className="field-row" style={{ alignItems: "center" }}>
                      {enrollSamples.length < SPEAKER_PHRASES.length ? (
                        <button
                          type="button"
                          className={`btn small ${sampleRecording === "enroll" ? "danger" : "primary"}`}
                          disabled={
                            speakerBusy ||
                            micTesting ||
                            (Boolean(sampleRecording) && sampleRecording !== "enroll")
                          }
                          onClick={() =>
                            sampleRecording === "enroll"
                              ? void finishSampleRecording()
                              : void startSampleRecording("enroll")
                          }
                        >
                          {sampleRecording === "enroll" ? (
                            <>
                              <Square size={14} /> Detener ({recordSeconds} s)
                            </>
                          ) : (
                            <>
                              <Mic size={14} /> Grabar muestra {enrollSamples.length + 1}
                            </>
                          )}
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="btn small primary"
                          disabled={speakerBusy}
                          onClick={() => void submitEnrollment(enrollSamplesRef.current)}
                        >
                          {speakerBusy ? (
                            <Loader2 size={14} className="spin" />
                          ) : (
                            <Save size={14} />
                          )}{" "}
                          Reintentar guardar
                        </button>
                      )}
                      {enrollSamples.length > 0 && !speakerBusy && !sampleRecording && (
                        <button
                          type="button"
                          className="btn small ghost"
                          onClick={() => {
                            enrollSamplesRef.current = [];
                            setEnrollSamples([]);
                            setSpeakerError(null);
                          }}
                        >
                          Grabar de nuevo
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn small ghost"
                        disabled={speakerBusy}
                        onClick={cancelEnrollment}
                      >
                        Cancelar
                      </button>
                    </div>
                    {speakerBusy && (
                      <p className="card-hint">
                        <Loader2 size={12} className="spin" /> Creando tu huella de voz… (si falta
                        el modelo se descarga una sola vez, 27 MB)
                      </p>
                    )}
                  </div>
                )}

                {testResult && (
                  <p className={`card-hint ${testResult.matched ? "speaker-ok" : "speaker-bad"}`}>
                    {testResult.matched
                      ? `✓ Coincide contigo: similitud ${Math.round(testResult.similarity * 100)} %.`
                      : `✗ No coincide con tu voz: similitud ${Math.round(testResult.similarity * 100)} %. Prueba a bajar un poco la similitud mínima o vuelve a registrar tu voz.`}
                  </p>
                )}
                {speakerError && <p className="card-hint speaker-bad">{speakerError}</p>}
                {!view.speaker.model_ready && !enrolling && (
                  <p className="card-hint">
                    El modelo de voz (27 MB) se descargará automáticamente la primera vez que
                    registres tu voz.
                  </p>
                )}
              </section>

              <section className="settings-card span-2">
                <div className="card-title">
                  <Mic size={16} /> Micrófono
                </div>
                <div className="field-row" style={{ alignItems: "flex-end" }}>
                  <label className="field grow">
                    <span>
                      Micrófono de entrada
                      {micDevicesLoading ? " · buscando micrófonos…" : ""}
                    </span>
                    <select
                      value={draft.mic_device_id ?? ""}
                      disabled={micTesting}
                      onChange={(e) => {
                        const id = e.target.value;
                        const device = micDevices.find((m) => m.deviceId === id);
                        setDraft({
                          ...draft,
                          mic_device_id: id,
                          mic_device_label: device?.label ?? "",
                        });
                      }}
                    >
                      <option value="">Automático (predeterminado de Windows)</option>
                      {draft.mic_device_id &&
                        !micDevices.some((m) => m.deviceId === draft.mic_device_id) && (
                          <option value={draft.mic_device_id}>
                            {draft.mic_device_label || "Micrófono guardado"} (no conectado ahora)
                          </option>
                        )}
                      {micDevices.map((m) => (
                        <option key={m.deviceId} value={m.deviceId}>
                          {m.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <button
                    type="button"
                    className={`btn small ${micTesting ? "danger" : "secondary"}`}
                    onClick={() =>
                      micTesting ? void stopMicTest() : void startMicTest()
                    }
                    disabled={
                      micTestBusy || Boolean(sampleRecording) || speakerBusy
                    }
                  >
                    {micTesting ? (
                      <>
                        <Square size={14} /> Detener prueba
                      </>
                    ) : micTestBusy ? (
                      <>
                        <Loader2 size={14} className="spin" /> Abriendo…
                      </>
                    ) : (
                      <>
                        <Mic size={14} /> Probar micrófono
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    className="btn small ghost"
                    disabled={micDevicesLoading || micTesting}
                    onClick={() => void refreshMicDevices(true)}
                    title="Actualizar lista de micrófonos"
                  >
                    <RefreshCw size={14} className={micDevicesLoading ? "spin" : ""} />
                  </button>
                </div>
                <p className="card-hint">
                  «Automático» sigue el micrófono predeterminado de Windows y cambia solo al
                  conectar o quitar un set de audio (p. ej. pasa al micrófono integrado de la
                  laptop). Si eliges uno concreto y se desconecta, XARMAN usa el predeterminado
                  mientras vuelve. Recuerda pulsar «Guardar ajustes».
                </p>

                {micTesting && (
                  <div className="secret-row">
                    <div className="secret-meta">
                      <span className="secret-name">Prueba de micrófono en vivo</span>
                      <span className={`status-pill ${micVoiceDetected ? "ok" : "off"}`}>
                        {micVoiceDetected ? "Voz detectada" : "Silencio / fondo"}
                      </span>
                    </div>
                    <div className="mic-meter" aria-hidden="true">
                      <div
                        className={`mic-meter-fill ${micVoiceDetected ? "voice" : ""}`}
                        style={{ width: `${micMeterPct}%` }}
                      />
                      {micSample && (
                        <div
                          className="mic-meter-threshold"
                          style={{ left: `${micThresholdPct}%` }}
                          title="Umbral de activación"
                        />
                      )}
                    </div>
                    <p className="card-hint">
                      {micSample
                        ? `${Math.round(micSample.db)} dB · umbral ${Math.round(micSample.thresholdDb)} dB · entrada real: «${micSample.label || micTestLabel || "micrófono"}»`
                        : "Esperando audio del micrófono…"}
                    </p>
                  </div>
                )}
                {micTestError && <p className="card-hint speaker-bad">{micTestError}</p>}

                <div className="field-row">
                  <label className="field grow">
                    <span>
                      Sensibilidad del micrófono: {draft.mic_sensitivity ?? 5}/10 (
                      {sensitivityLabel(draft.mic_sensitivity ?? 5)})
                    </span>
                    <input
                      type="range"
                      min={1}
                      max={10}
                      step={1}
                      value={draft.mic_sensitivity ?? 5}
                      onChange={(e) => {
                        const value = Number(e.target.value);
                        setDraft({ ...draft, mic_sensitivity: value });
                        micMonitorRef.current?.setSensitivity(value);
                      }}
                    />
                  </label>
                </div>
                <p className="card-hint">
                  Sube la sensibilidad si te cuesta que XARMAN te escuche (voz suave o micrófono
                  lejos); bájala si se activa con ventilador, TV o ruido de fondo. Con tu huella
                  de voz activa, las voces ajenas se siguen ignorando.
                </p>

                <div className="field-row">
                  <label className="toggle-row" style={{ flex: "1 1 220px" }}>
                    <input
                      type="checkbox"
                      checked={draft.mic_echo_cancellation !== false}
                      disabled={micTesting}
                      onChange={(e) =>
                        setDraft({ ...draft, mic_echo_cancellation: e.target.checked })
                      }
                    />
                    <span>
                      <strong>Cancelar eco</strong>
                      <small>Evita que XARMAN se escuche a sí mismo por los altavoces.</small>
                    </span>
                  </label>
                  <label className="toggle-row" style={{ flex: "1 1 220px" }}>
                    <input
                      type="checkbox"
                      checked={draft.mic_noise_suppression !== false}
                      disabled={micTesting}
                      onChange={(e) =>
                        setDraft({ ...draft, mic_noise_suppression: e.target.checked })
                      }
                    />
                    <span>
                      <strong>Suprimir ruido</strong>
                      <small>Filtra ventiladores, teclado y zumbidos de fondo.</small>
                    </span>
                  </label>
                  <label className="toggle-row" style={{ flex: "1 1 220px" }}>
                    <input
                      type="checkbox"
                      checked={draft.mic_auto_gain !== false}
                      disabled={micTesting}
                      onChange={(e) => setDraft({ ...draft, mic_auto_gain: e.target.checked })}
                    />
                    <span>
                      <strong>Volumen automático</strong>
                      <small>Sube tu voz cuando estás lejos del micrófono.</small>
                    </span>
                  </label>
                </div>
                <p className="card-hint">
                  Al conectar o quitar el set de audio, XARMAN se reconecta solo y sigue
                  escuchando, sin reiniciar la app. Para cambiar el volumen o el micrófono
                  predeterminado de Windows: Configuración → Sistema → Sonido → Entrada.
                </p>
              </section>

              <section className="settings-card">
                <div className="card-title">
                  <ShieldCheck size={16} /> Agente y seguridad
                </div>
                <label className="field">
                  <span>Autonomía y permisos</span>
                  <select
                    value={draft.permission_mode}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        permission_mode: e.target.value as AppSettings["permission_mode"],
                      })
                    }
                  >
                    <option value="autonomous">
                      Autónomo (recomendado para ti): actúa sin pedir permiso; bloquea acciones
                      catastróficas y audita todo
                    </option>
                    <option value="auto_sensitive">
                      Semi-autónomo: cerrar apps y escribir archivos sin preguntar; PowerShell sí
                      pregunta
                    </option>
                    <option value="ask">
                      Preguntar siempre: confirmación para toda acción sensible
                    </option>
                  </select>
                </label>
                <label className="field">
                  <span>Máximo de pasos por tarea: {draft.max_steps}</span>
                  <input
                    type="range"
                    min={1}
                    max={25}
                    value={draft.max_steps}
                    onChange={(e) =>
                      setDraft({ ...draft, max_steps: Number(e.target.value) })
                    }
                  />
                </label>
                <label className="field">
                  <span>Comando de OpenCode CLI (delegación y automodificación)</span>
                  <input
                    value={draft.opencode_command}
                    onChange={(e) =>
                      setDraft({ ...draft, opencode_command: e.target.value })
                    }
                    placeholder="opencode (se detecta OpenCode Desktop automáticamente)"
                    spellCheck={false}
                  />
                </label>
                <p className="card-hint">
                  Con <strong>self_modify</strong> XARMAN puede modificar su propio código fuente
                  siguiendo tus instrucciones (agente OpenCode CLI en la carpeta del proyecto) y
                  con <strong>restart_xarman</strong> reiniciarse para aplicar los cambios. En
                  modo Autónomo se ejecuta sin diálogo; en los otros modos pide confirmación.
                </p>
                <p className="card-hint">
                  En modo <strong>Autónomo</strong> XARMAN abre apps, reproduce música, cierra
                  ventanas, escribe archivos y ejecuta PowerShell sin preguntar (si estás fuera
                  del PC), pero bloquea automáticamente comandos destructivos como formatear
                  discos o borrar carpetas del sistema y deja todo en la auditoría. Las acciones
                  siguen limitadas a tu carpeta de usuario y las claves nunca se exponen. Puedes
                  volver a los modos con confirmación cuando quieras.
                </p>
              </section>

              <section className="settings-card span-2">
                <div className="card-title">
                  <Sparkles size={16} /> Manos libres y activación
                </div>
                <div className="field-row">
                  <label className="field grow">
                    <span>Modo de activación</span>
                    <select
                      value={draft.addressing_mode}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          addressing_mode: e.target.value as AppSettings["addressing_mode"],
                        })
                      }
                    >
                      <option value="followup">
                        Seguimiento (recomendado): nombre + ventana de conversación
                      </option>
                      <option value="strict">
                        Estricto: siempre exige la palabra de activación
                      </option>
                      <option value="free">
                        Libre: todo lo escuchado se envía (solo pruebas)
                      </option>
                    </select>
                  </label>
                  <label className="field" style={{ flex: "0 0 130px" }}>
                    <span>Ventana (segundos)</span>
                    <input
                      type="number"
                      min={5}
                      max={120}
                      value={draft.followup_seconds}
                      onChange={(e) =>
                        setDraft({ ...draft, followup_seconds: Number(e.target.value) })
                      }
                    />
                  </label>
                  <label className="field" style={{ flex: "0 0 150px" }}>
                    <span>Espera tras «{draft.wake_word || "Xarman"}» (s)</span>
                    <input
                      type="number"
                      min={2}
                      max={30}
                      value={draft.wake_wait_seconds}
                      onChange={(e) =>
                        setDraft({ ...draft, wake_wait_seconds: Number(e.target.value) })
                      }
                    />
                  </label>
                </div>
                <div className="field-row">
                  <label className="field grow">
                    <span>Palabra de activación</span>
                    <input
                      value={draft.wake_word}
                      onChange={(e) => setDraft({ ...draft, wake_word: e.target.value })}
                      placeholder="Xarman"
                      spellCheck={false}
                    />
                  </label>
                  <label className="field grow">
                    <span>Modelo clasificador (opcional, vacío = automático)</span>
                    <input
                      value={draft.gate_model}
                      onChange={(e) => setDraft({ ...draft, gate_model: e.target.value })}
                      placeholder="deepseek-v4.1-flash-fast"
                      spellCheck={false}
                    />
                  </label>
                </div>
                <p className="card-hint">
                  En manos libres, XARMAN solo ejecuta si escucha «{draft.wake_word || "Xarman"}»
                  (al inicio o al final de la frase). Si solo dices su nombre o dejas la frase a
                  medias («necesito que…»), espera en silencio hasta{" "}
                  {draft.wake_wait_seconds || 8} s para que termines de hablar y no te interrumpe.
                  Dentro de la ventana de conversación, un clasificador rápido sin herramientas
                  decide entre <strong>sí</strong> (ejecuta), <strong>no</strong> (ignora en
                  silencio) o <strong>duda</strong> (te pregunta «¿Te refieres a mí, señor?» antes
                  de hacer nada). Las frases ignoradas no se guardan ni salen de tu PC.
                </p>
              </section>

              <section className="settings-card span-2">
                <div className="card-title">
                  <Smartphone size={16} /> Control remoto desde el celular
                </div>
                <label className="toggle-row">
                  <input
                    type="checkbox"
                    checked={draft.remote_enabled === true}
                    disabled={draft.guardian_enabled === true}
                    onChange={(e) => setDraft({ ...draft, remote_enabled: e.target.checked })}
                  />
                  <span>
                    <strong>Activar control remoto en la red local (Wi-Fi de casa)</strong>
                    <small>
                      Sirve la misma esfera en el celular (app web instalable): órdenes por voz o
                      texto y botones de música (⏮ ⏯ ⏭, volumen). Solo funciona con el PC
                      encendido y en la misma red Wi-Fi; no usa Bluetooth ni abre puertos a
                      internet. Marca la casilla y pulsa «Guardar ajustes». El modo guardián lo
                      mantiene activo para poder autorizar la alarma desde el celular.
                    </small>
                  </span>
                </label>
                <label className="toggle-row">
                  <input
                    type="checkbox"
                    checked={draft.remote_tts_pc !== false}
                    disabled={!draft.remote_enabled}
                    onChange={(e) => setDraft({ ...draft, remote_tts_pc: e.target.checked })}
                  />
                  <span>
                    <strong>XARMAN responde con voz en el PC (altavoces)</strong>
                    <small>
                      Las respuestas a órdenes enviadas desde el celular se escuchan en los
                      altavoces del PC, igual que si le hablaras allí; la orden y la respuesta
                      también aparecen en el chat del PC.
                    </small>
                  </span>
                </label>
                <label className="toggle-row">
                  <input
                    type="checkbox"
                    checked={draft.remote_tts_phone === true}
                    disabled={!draft.remote_enabled}
                    onChange={(e) => setDraft({ ...draft, remote_tts_phone: e.target.checked })}
                  />
                  <span>
                    <strong>XARMAN responde también con voz en el celular</strong>
                    <small>
                      Además de la voz del PC, el celular reproduce la respuesta (déjalo
                      desactivado si estás con música o no quieres doble voz).
                    </small>
                  </span>
                </label>
                <label className="toggle-row">
                  <input
                    type="checkbox"
                    checked={draft.remote_quiet !== false}
                    disabled={!draft.remote_enabled}
                    onChange={(e) => setDraft({ ...draft, remote_quiet: e.target.checked })}
                  />
                  <span>
                    <strong>Modo discreto en el celular (reunión): hablar poco</strong>
                    <small>
                      Las órdenes del celular reciben respuestas muy cortas y el PC no narra
                      herramientas («Ejecutando comando», «Buscando…»). Si mandas una frase
                      entre comillas, solo se pronuncia la frase. Ideal en reuniones o con
                      música; desactívalo si quieres respuestas detalladas desde el celular.
                    </small>
                  </span>
                </label>

                {!view.settings.remote_enabled ? (
                  <p className="card-hint">
                    Actívalo y pulsa «Guardar ajustes» para iniciar el servidor remoto y mostrar
                    aquí el código de emparejamiento y el QR para tu celular.
                  </p>
                ) : remoteLoading && !remoteInfo ? (
                  <p className="card-hint">
                    <Loader2 size={12} className="spin" /> Preparando servidor remoto y
                    certificados locales…
                  </p>
                ) : remoteError ? (
                  <p className="card-hint speaker-bad">{remoteError}</p>
                ) : remoteInfo ? (
                  <div className="remote-panel">
                    <div className="remote-panel-head">
                      <span className={`status-pill ${remoteInfo.running ? "ok" : "off"}`}>
                        {remoteInfo.running ? "Servidor remoto activo" : "Servidor remoto detenido"}
                      </span>
                      {remoteInfo.lan_ip && (
                        <span className="remote-label">IP local del PC: {remoteInfo.lan_ip}</span>
                      )}
                    </div>
                    {remoteInfo.errors.http && (
                      <p className="card-hint speaker-bad">HTTP: {remoteInfo.errors.http}</p>
                    )}
                    {remoteInfo.errors.tls && (
                      <p className="card-hint speaker-bad">HTTPS: {remoteInfo.errors.tls}</p>
                    )}
                    {remoteInfo.errors.https && (
                      <p className="card-hint speaker-bad">HTTPS: {remoteInfo.errors.https}</p>
                    )}
                    {remoteInfo.lan_ip ? (
                      <>
                        <div className="remote-panel-grid">
                          <div className="remote-qr-box">
                            {remoteInfo.qr_data_url ? (
                              <img
                                className="remote-qr-img"
                                src={remoteInfo.qr_data_url}
                                alt="Código QR para conectar el celular"
                              />
                            ) : (
                              <span className="card-hint">Generando QR…</span>
                            )}
                            <span className="remote-qr-caption">
                              Escanéalo con la cámara del Xiaomi
                            </span>
                          </div>
                          <div className="remote-info-col">
                            <div className="remote-code-row">
                              <div>
                                <span className="remote-label">Código de emparejamiento</span>
                                <strong className="remote-code">{remoteInfo.pair_code}</strong>
                                <small className="remote-expiry">
                                  Vence{" "}
                                  {new Date(remoteInfo.pair_expires_at).toLocaleTimeString(
                                    "es-CO",
                                    { hour: "2-digit", minute: "2-digit" },
                                  )}
                                </small>
                              </div>
                              <button
                                type="button"
                                className="btn small secondary"
                                disabled={remoteBusy}
                                onClick={() => void handleNewRemoteCode()}
                              >
                                <RefreshCw size={14} /> Nuevo código
                              </button>
                            </div>
                            <ol className="remote-steps">
                              <li>
                                <strong>Instala el certificado en el celular (solo la primera vez):</strong>{" "}
                                abre en Chrome <code>{remoteInfo.ca_crt_url}</code> y luego en el
                                Xiaomi ve a Ajustes → Seguridad y privacidad → Cifrado y
                                credenciales → Instalar un certificado → Certificado de CA → elige{" "}
                                <code>XARMAN-Local-CA.crt</code>.
                              </li>
                              <li>
                                <strong>Escanea el QR</strong> o abre{" "}
                                <code>{remoteInfo.https_url}</code> y escribe el código de 6
                                dígitos. El QR abre una guía paso a paso para el Xiaomi.
                              </li>
                              <li>
                                En Chrome: menú ⋮ → <strong>Agregar a pantalla de inicio</strong>{" "}
                                para tener la esfera como app.
                              </li>
                            </ol>
                            <div className="remote-url-row">
                              <span className="remote-label">Enlace seguro (HTTPS, con voz)</span>
                              <code className="remote-url">{remoteInfo.https_url}</code>
                            </div>
                            <div className="remote-url-row">
                              <span className="remote-label">
                                Enlace de configuración / respaldo (HTTP, sin micrófono en el
                                navegador)
                              </span>
                              <code className="remote-url">{remoteInfo.setup_url}</code>
                            </div>
                          </div>
                        </div>
                        <div className="remote-devices">
                          <div className="remote-devices-head">
                            <span className="remote-label">
                              Celulares emparejados ({remoteInfo.devices.length})
                            </span>
                            <button
                              type="button"
                              className="btn small ghost"
                              disabled={remoteBusy}
                              onClick={() => void refreshRemoteInfo()}
                            >
                              <RefreshCw size={13} /> Actualizar
                            </button>
                          </div>
                          {remoteInfo.devices.length === 0 ? (
                            <p className="card-hint">Todavía no hay ningún celular emparejado.</p>
                          ) : (
                            remoteInfo.devices.map((device) => (
                              <div className="remote-device-row" key={device.id}>
                                <div>
                                  <strong>{device.name}</strong>
                                  <small>
                                    Emparejado{" "}
                                    {new Date(device.created_at).toLocaleDateString("es-CO")} ·
                                    último uso{" "}
                                    {device.last_seen_at
                                      ? new Date(device.last_seen_at).toLocaleString("es-CO")
                                      : "—"}
                                  </small>
                                </div>
                                <button
                                  type="button"
                                  className="btn small ghost danger-text"
                                  disabled={remoteBusy}
                                  onClick={() => void handleDeleteRemoteDevice(device.id)}
                                  title="Desemparejar celular"
                                >
                                  <Trash2 size={14} />
                                </button>
                              </div>
                            ))
                          )}
                        </div>
                      </>
                    ) : (
                      <p className="card-hint speaker-bad">
                        No se encontró una red Wi-Fi o Ethernet local. Conecta el PC al Wi-Fi de
                        casa para obtener la dirección del celular.
                      </p>
                    )}
                    <details className="remote-firewall">
                      <summary className="card-hint">
                        ¿El celular no logra conectarse? Permitir XARMAN en el Firewall de Windows
                      </summary>
                      <p className="card-hint">
                        Pide permisos de administrador una sola vez y abre solo los puertos
                        4766/4767 para equipos de tu red local.
                      </p>
                      <button
                        type="button"
                        className="btn small secondary"
                        disabled={remoteBusy}
                        onClick={() => void handleAllowFirewall()}
                      >
                        <ShieldCheck size={14} /> Permitir en Firewall de Windows
                      </button>
                    </details>
                  </div>
                ) : null}
              </section>

              <section className="settings-card span-2">
                <div className="card-title">
                  <ShieldCheck size={16} /> Modo guardián (anti-tamper)
                </div>
                <label className="toggle-row">
                  <input
                    type="checkbox"
                    checked={draft.guardian_enabled === true}
                    onChange={(e) => {
                      const checked = e.target.checked;
                      setDraft({
                        ...draft,
                        guardian_enabled: checked,
                        remote_enabled: checked ? true : draft.remote_enabled,
                      });
                    }}
                  />
                  <span>
                    <strong>
                      Alarma si alguien mueve el mouse o toca el teclado del PC
                    </strong>
                    <small>
                      Si alguien toca físicamente el PC, la esfera roja se vuelve gigante a
                      pantalla completa con el texto «¡Me estás tocando sin autorización!» y no
                      se puede minimizar ni cerrar desde el PC; no reproduce voz para no
                      interrumpir la música. XARMAN también se pone rojo en el HUD y el celular.
                      Sigue bloqueada hasta que
                      autorices desde el celular con el botón «Te autorizo» o diciendo «te
                      autorizo»; entonces se quita y el guardián se pausa 2
                      minutos. Antes de tocar el PC puedes decir desde el celular «voy a
                      manipular el PC» para pausarlo 2 minutos (luego se reactiva solo), o
                      «activa el guardián» para reactivarlo antes.
                      Ignora los
                      movimientos y teclas que hace XARMAN mismo al controlar la música.
                      Recuerda pulsar «Guardar ajustes»; funciona mientras
                      XARMAN esté abierto (con la ventana minimizada también) y necesita el control
                      remoto activo con tu celular emparejado.
                    </small>
                  </span>
                </label>
                <div className="field-row" style={{ alignItems: "center" }}>
                  <button
                    type="button"
                    className="btn small secondary"
                    disabled={guardianTesting}
                    onClick={() => void handleTestGuardian()}
                  >
                    <ShieldCheck size={14} />{" "}
                    {guardianTesting ? "Lanzando alarma…" : "Probar alarma ahora"}
                  </button>
                  <span className="card-hint">
                    La alarma de prueba funciona aunque el modo guardián esté desactivado. La
                    pantalla completa solo se bloquea si el control remoto está activo y hay un
                    celular emparejado para autorizar.
                  </span>
                </div>
              </section>

              <section className="settings-card span-2">
                <div className="card-title">
                  <Brain size={16} /> Personalidad extra
                </div>
                <label className="field">
                  <span>Instrucciones personalizadas (opcional)</span>
                  <textarea
                    rows={3}
                    value={draft.custom_instructions}
                    onChange={(e) =>
                      setDraft({ ...draft, custom_instructions: e.target.value })
                    }
                    placeholder="Ej.: llámame Wilson, avísame antes de abrir el navegador, responde con humor sutil…"
                  />
                </label>
              </section>

              <div className="settings-footer span-2">
                <button type="button" className="btn ghost" onClick={onClose}>
                  Cancelar
                </button>
                <button
                  type="button"
                  className="btn primary"
                  disabled={saving}
                  onClick={() => void handleSaveSettings()}
                >
                  {saving ? <Loader2 size={16} className="spin" /> : <Save size={16} />}{" "}
                  Guardar ajustes
                </button>
              </div>
            </div>
          )}

          {tab === "audit" && (
            <div className="panel-tab">
              <div className="panel-tab-head">
                <div>
                  <h3>Registro de auditoría</h3>
                  <p>Cada herramienta ejecutada por Xarman queda registrada aquí.</p>
                </div>
                <button
                  type="button"
                  className="btn small secondary"
                  onClick={() => void refreshAudit()}
                  disabled={loadingTab}
                >
                  <RefreshCw size={14} className={loadingTab ? "spin" : ""} /> Actualizar
                </button>
              </div>
              {loadingTab && audit.length === 0 ? (
                <div className="empty-state">
                  <Loader2 className="spin" size={20} /> Cargando…
                </div>
              ) : audit.length === 0 ? (
                <div className="empty-state">
                  Aún no hay acciones registradas. Pídele algo a Xarman, señor.
                </div>
              ) : (
                <div className="audit-list">
                  {audit.map((entry, index) => (
                    <div className="audit-row" key={`${entry.ts}-${index}`}>
                      <div className="audit-line">
                        <span className={`dot ${entry.ok ? "ok" : "bad"}`} />
                        <strong>{entry.tool}</strong>
                        <span className={`risk-badge small ${entry.risk}`}>{entry.risk}</span>
                        <span className="audit-decision">
                          {DECISION_LABELS[entry.decision] ?? entry.decision}
                        </span>
                        <span className="audit-time">
                          {new Date(entry.ts).toLocaleString("es-CO")} · {entry.duration_ms} ms
                        </span>
                      </div>
                      <div className="audit-args">args: {entry.args}</div>
                      <div className="audit-output">{entry.output}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {tab === "memory" && (
            <div className="panel-tab">
              <div className="panel-tab-head">
                <div>
                  <h3>Memoria a largo plazo</h3>
                  <p>Datos que Xarman recuerda de ti y usa para personalizar sus respuestas.</p>
                </div>
              </div>
              {loadingTab ? (
                <div className="empty-state">
                  <Loader2 className="spin" size={20} /> Cargando…
                </div>
              ) : Object.keys(memory.facts).length === 0 ? (
                <div className="empty-state">
                  Xarman todavía no recuerda nada. Cuéntale algo sobre ti y lo guardará.
                </div>
              ) : (
                <div className="memory-groups">
                  {Object.entries(memory.facts).map(([category, facts]) => (
                    <div className="memory-group" key={category}>
                      <div className="memory-cat">{category}</div>
                      {Object.entries(facts).map(([key, value]) => (
                        <div className="memory-row" key={key}>
                          <div>
                            <span className="memory-key">{key}</span>
                            <span className="memory-value">{value}</span>
                          </div>
                          <button
                            type="button"
                            className="icon-btn small danger-text"
                            title="Olvidar"
                            onClick={() => void handleDeleteFact(category, key)}
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                      ))}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
