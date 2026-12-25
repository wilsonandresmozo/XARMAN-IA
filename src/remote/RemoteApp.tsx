import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowUp,
  Download,
  Loader2,
  LogOut,
  Mic,
  Play,
  ShieldCheck,
  SkipBack,
  SkipForward,
  Smartphone,
  Square,
  Volume1,
  Volume2,
  VolumeX,
  Waves,
  Wifi,
  WifiOff,
} from "lucide-react";
import HudCanvas from "../components/HudCanvas";
import { blobToBase64, cleanForSpeech, playAudioBase64, type PlaybackHandle } from "../lib/audio";
import type { ActivityState, SpeechOut } from "../lib/types";
import { VoiceCapture, micConfigFrom } from "../lib/voiceCapture";

declare global {
  interface Window {
    XarmanNative?: {
      saveToken?: (token: string, name?: string) => void;
      clearToken?: () => void;
      startRecording?: () => boolean;
      stopRecording?: () => string;
      cancelRecording?: () => void;
    };
  }
}

const TOKEN_KEY = "xarman.remote.token";
const isNativeWrapper = typeof window !== "undefined" && Boolean(window.XarmanNative);
const hasNativeRecorder =
  typeof window !== "undefined" && typeof window.XarmanNative?.startRecording === "function";

function syncNativeToken(token: string, name = ""): void {
  try {
    window.XarmanNative?.saveToken?.(token, name);
  } catch {
    /* fuera de la app nativa */
  }
}

function cancelNativeRecordingSafe(): void {
  try {
    window.XarmanNative?.cancelRecording?.();
  } catch {
    /* fuera de la app nativa */
  }
}

interface DeviceInfo {
  id: string;
  name: string;
  created_at?: string;
  last_seen_at?: string;
}

interface MeResponse {
  device: DeviceInfo;
  app_version: string;
  secure: boolean;
  tts_phone: boolean;
  voice_enabled: boolean;
  wake_word: string;
}

interface StateResponse {
  activity: string;
  busy: boolean;
  guardian_alarm?: boolean;
  bass_enabled?: boolean;
  bass_available?: boolean;
  awaitingCommand: boolean;
  pendingConfirm: boolean;
  followupActive: boolean;
  handsFree: boolean;
  recording: boolean;
  wakeWord: string;
  tts_phone: boolean;
  updatedAt: number;
}

interface PairResponse {
  token: string;
  device: DeviceInfo;
  app_version: string;
  secure: boolean;
}

interface CommandResponse {
  reply: string;
  cancelled?: boolean;
  voice?: string;
  pc_voice?: boolean;
}

interface ChatLine {
  id: number;
  role: "user" | "assistant" | "system";
  text: string;
}

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice?: Promise<{ outcome: string }>;
}

function getStoredToken(): string {
  try {
    return localStorage.getItem(TOKEN_KEY) ?? "";
  } catch {
    return "";
  }
}

function storeToken(token: string): void {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* almacenamiento no disponible */
  }
}

async function remoteFetch<T>(
  pathname: string,
  options: RequestInit = {},
  tokenOverride?: string,
): Promise<T> {
  const headers: Record<string, string> = {
    ...((options.headers as Record<string, string> | undefined) ?? {}),
  };
  if (options.body && !headers["Content-Type"]) headers["Content-Type"] = "application/json";
  const token = tokenOverride !== undefined ? tokenOverride : getStoredToken();
  if (token) headers["X-Xarman-Remote"] = token;
  const res = await fetch(pathname, { ...options, headers });
  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  if (!res.ok) {
    const message =
      data && typeof data === "object" && "error" in data
        ? String((data as { error: unknown }).error)
        : `Error ${res.status}`;
    const err = new Error(message) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }
  return data as T;
}

function asActivity(value: string | undefined): ActivityState {
  switch (value) {
    case "listening":
    case "thinking":
    case "acting":
    case "speaking":
    case "error":
      return value;
    default:
      return "idle";
  }
}

function defaultDeviceName(): string {
  const ua = navigator.userAgent || "";
  const match = /Android[^;]*;\s*([^;)]+?)(?:\s+Build\/|\))/i.exec(ua);
  const model = match?.[1]?.trim() ?? "";
  if (model && model.length > 1 && model.length <= 20 && /^[A-Za-z]/.test(model) && model.toUpperCase() !== "K") {
    return model;
  }
  if (/Android/i.test(ua)) return "Celular Android";
  if (/iPhone|iPad|iPod/i.test(ua)) return "iPhone";
  return "Celular";
}

function statusLabel(activity: ActivityState): string {
  switch (activity) {
    case "listening":
      return "ESCUCHANDO";
    case "thinking":
      return "PROCESANDO";
    case "acting":
      return "EJECUTANDO";
    case "speaking":
      return "HABLANDO";
    case "error":
      return "ERROR";
    default:
      return "EN ESPERA";
  }
}

function toolLabel(tool: string, argsSummary?: string): string {
  void argsSummary;
  switch (tool) {
    case "play_music":
      return "Buscando y reproduciendo música…";
    case "open_application":
      return "Abriendo aplicación…";
    case "open_url":
      return "Abriendo enlace…";
    case "list_open_windows":
      return "Revisando ventanas abiertas…";
    case "manage_window":
      return "Ajustando ventanas…";
    case "keyboard_action":
      return "Pulsando teclas…";
    case "mouse_action":
      return "Moviendo el ratón…";
    case "read_screen":
      return "Leyendo la pantalla…";
    case "inspect_window":
      return "Inspeccionando la ventana…";
    case "take_screenshot":
      return "Tomando captura…";
    case "get_system_info":
      return "Consultando el sistema…";
    case "close_application":
      return "Cerrando aplicación…";
    case "delegate_to_opencode":
      return "Delegando tarea a OpenCode…";
    default:
      return "Ejecutando acción…";
  }
}

export default function RemoteApp() {
  const paramsRef = useRef<URLSearchParams>(new URLSearchParams(window.location.search));
  const startedRef = useRef(false);
  const [phase, setPhase] = useState<"boot" | "setup" | "pair" | "main">("boot");
  const [me, setMe] = useState<MeResponse | null>(null);
  const [pairCodeInput, setPairCodeInput] = useState(() => paramsRef.current.get("pair") ?? "");
  const [pairNameInput, setPairNameInput] = useState(() => defaultDeviceName());
  const [pairError, setPairError] = useState<string | null>(null);
  const [pairBusy, setPairBusy] = useState(false);
  const [secureContext, setSecureContext] = useState(false);

  const [orbActivity, setOrbActivity] = useState<ActivityState>("idle");
  const [serverState, setServerState] = useState<StateResponse | null>(null);
  const [ttsPhone, setTtsPhone] = useState(true);
  const [guardianAlarm, setGuardianAlarm] = useState(false);
  const [bassEnabled, setBassEnabled] = useState(false);
  const [bassAvailable, setBassAvailable] = useState(false);
  const [connected, setConnected] = useState(true);
  const [sseConnected, setSseConnected] = useState(false);
  const [messages, setMessages] = useState<ChatLine[]>([]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [toolStatus, setToolStatus] = useState<string | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  const [recording, setRecording] = useState(false);
  const [startingRec, setStartingRec] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [recSeconds, setRecSeconds] = useState(0);
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [showInstallHelp, setShowInstallHelp] = useState(false);
  const [isStandalone, setIsStandalone] = useState(() => {
    try {
      return (
        window.matchMedia?.("(display-mode: standalone)").matches ||
        Boolean((navigator as unknown as { standalone?: boolean }).standalone)
      );
    } catch {
      return false;
    }
  });

  const messageIdRef = useRef(1);
  const sendingRef = useRef(false);
  const speakingRef = useRef(false);
  const audioRef = useRef<PlaybackHandle | null>(null);
  const captureRef = useRef<VoiceCapture | null>(null);
  const recTimerRef = useRef<number | null>(null);
  const recAutoStopRef = useRef<number | null>(null);
  const hintTimerRef = useRef<number | null>(null);
  const errorTimerRef = useRef<number | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const stopTalkingRef = useRef<() => void>(() => {});
  const ttsPhoneRef = useRef(true);
  const serverBusyRef = useRef(false);

  useEffect(() => {
    ttsPhoneRef.current = ttsPhone;
  }, [ttsPhone]);

  useEffect(() => {
    serverBusyRef.current = Boolean(serverState?.busy);
  }, [serverState]);

  const pushMessage = useCallback((role: ChatLine["role"], text: string) => {
    const id = messageIdRef.current++;
    setMessages((prev) => [...prev.slice(-29), { id, role, text }]);
  }, []);

  const showHint = useCallback((message: string) => {
    setHint(message);
    if (hintTimerRef.current) window.clearTimeout(hintTimerRef.current);
    hintTimerRef.current = window.setTimeout(() => setHint(null), 2400);
  }, []);

  const completePair = useCallback(async (code: string, name: string): Promise<void> => {
    const paired = await remoteFetch<PairResponse>(
      "/remote-api/pair",
      { method: "POST", body: JSON.stringify({ code, name }) },
      "",
    );
    storeToken(paired.token);
    const meData = await remoteFetch<MeResponse>("/remote-api/me", {}, paired.token);
    syncNativeToken(paired.token, meData.device?.name ?? "");
    setMe(meData);
    setTtsPhone(meData.tts_phone);
    setSecureContext(Boolean(window.isSecureContext && navigator.mediaDevices?.getUserMedia));
    setPairError(null);
    setPairBusy(false);
    setPhase("main");
    try {
      window.history.replaceState(null, "", "/m");
    } catch {
      /* ignorar */
    }
  }, []);

  const handleLogout = useCallback(() => {
    try {
      audioRef.current?.stop();
    } catch {
      /* ignorar */
    }
    audioRef.current = null;
    speakingRef.current = false;
    const capture = captureRef.current;
    captureRef.current = null;
    if (capture) {
      capture.stopManual();
      void capture.close();
    }
    if (recTimerRef.current) window.clearInterval(recTimerRef.current);
    if (recAutoStopRef.current) window.clearTimeout(recAutoStopRef.current);
    recTimerRef.current = null;
    recAutoStopRef.current = null;
    cancelNativeRecordingSafe();
    storeToken("");
    syncNativeToken("", "");
    setMe(null);
    setMessages([]);
    setServerState(null);
    setRecording(false);
    setTranscribing(false);
    setPairCodeInput("");
    setPhase("pair");
    try {
      window.history.replaceState(null, "", "/m");
    } catch {
      /* ignorar */
    }
  }, []);

  // Arranque: token guardado, emparejamiento automático por URL o pantalla de guía.
  useEffect(() => {
    if (startedRef.current) return;
    startedRef.current = true;
    const params = paramsRef.current;
    const pairParam = (params.get("pair") ?? "").trim();
    const remoteTokenParam = (params.get("remote_token") ?? "").trim();
    const setupParam = params.get("setup") === "1";
    const isHttp = window.location.protocol === "http:";
    setSecureContext(Boolean(window.isSecureContext && navigator.mediaDevices?.getUserMedia));

    void (async () => {
      const existing = remoteTokenParam || getStoredToken();
      if (existing) {
        try {
          const meData = await remoteFetch<MeResponse>("/remote-api/me", {}, existing);
          storeToken(existing);
          syncNativeToken(existing, meData.device?.name ?? "");
          setMe(meData);
          setTtsPhone(meData.tts_phone);
          setPhase("main");
          try {
            window.history.replaceState(null, "", "/m");
          } catch {
            /* ignorar */
          }
          return;
        } catch (error) {
          const status = (error as Error & { status?: number }).status;
          if (status === 401) {
            storeToken("");
            if (remoteTokenParam) syncNativeToken("", "");
          } else if (!remoteTokenParam) {
            setPairError("No se pudo conectar con el PC. ¿Está encendido XARMAN y en la misma red?");
            setPhase("pair");
            return;
          }
        }
      }
      if (setupParam && isHttp) {
        setPhase("setup");
        return;
      }
      if (pairParam) {
        try {
          await completePair(pairParam, defaultDeviceName());
          return;
        } catch (error) {
          setPairError(error instanceof Error ? error.message : "No se pudo emparejar.");
          setPairCodeInput(pairParam);
          setPhase("pair");
          return;
        }
      }
      setPhase("pair");
    })();
  }, [completePair]);

  // Instalación PWA (Android Chrome)
  useEffect(() => {
    const onPrompt = (event: Event) => {
      event.preventDefault();
      setInstallPrompt(event as BeforeInstallPromptEvent);
    };
    window.addEventListener("beforeinstallprompt", onPrompt);
    const media = window.matchMedia?.("(display-mode: standalone)");
    const onDisplayMode = () => {
      try {
        setIsStandalone(Boolean(media?.matches));
      } catch {
        /* ignorar */
      }
    };
    media?.addEventListener?.("change", onDisplayMode);
    return () => {
      window.removeEventListener("beforeinstallprompt", onPrompt);
      media?.removeEventListener?.("change", onDisplayMode);
    };
  }, []);

  useEffect(() => {
    if (phase !== "main") return;
    if (!window.isSecureContext || !("serviceWorker" in navigator)) return;
    navigator.serviceWorker.register("/sw.js").catch(() => {
      /* PWA opcional */
    });
  }, [phase]);

  // Polling del estado del PC (orbe sincronizado con la esfera de la ventana principal)
  useEffect(() => {
    if (phase !== "main") return;
    let cancelled = false;
    const poll = async () => {
      try {
        const state = await remoteFetch<StateResponse>("/remote-api/state");
        if (cancelled) return;
        setServerState(state);
        setConnected(true);
        setTtsPhone(state.tts_phone);
        setBassEnabled(state.bass_enabled === true);
        setBassAvailable(state.bass_available === true);
        const alarmActive = Boolean(state.guardian_alarm);
        setGuardianAlarm(alarmActive);
        if (alarmActive) {
          setOrbActivity("error");
        } else if (!sendingRef.current && !speakingRef.current) {
          setOrbActivity(asActivity(state.activity));
        }
      } catch (error) {
        if (cancelled) return;
        const status = (error as Error & { status?: number }).status;
        if (status === 401) handleLogout();
        else setConnected(false);
      }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 1500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [phase, handleLogout]);

  // Eventos en vivo del agente (herramientas, progreso)
  useEffect(() => {
    if (phase !== "main") return;
    const token = getStoredToken();
    if (!token) return;
    const source = new EventSource(`/remote-api/events?token=${encodeURIComponent(token)}`);
    source.onopen = () => setSseConnected(true);
    source.onerror = () => setSseConnected(false);
    const onAgentEvent = (event: Event) => {
      try {
        const data = JSON.parse((event as MessageEvent).data) as Record<string, unknown>;
        const kind = String(data.kind ?? "");
        if (kind === "tool_call") {
          setToolStatus(toolLabel(String(data.tool ?? ""), String(data.args_summary ?? "")));
          if (sendingRef.current || serverBusyRef.current) setOrbActivity("acting");
        } else if (kind === "tool_result") {
          if (sendingRef.current) setOrbActivity("thinking");
        } else if (kind === "status" && data.status === "thinking") {
          if (sendingRef.current) setOrbActivity("thinking");
        } else if (kind === "done") {
          setToolStatus(null);
        }
      } catch {
        /* evento malformado */
      }
    };
    source.addEventListener("agent-event", onAgentEvent);
    const onGuardianTamper = () => {
      setGuardianAlarm(true);
      setOrbActivity("error");
      try {
        navigator.vibrate?.([220, 100, 220, 100, 350]);
      } catch {
        /* sin vibración */
      }
    };
    const onGuardianTamperEnd = () => {
      setGuardianAlarm(false);
      setOrbActivity((prev) => (prev === "error" ? "idle" : prev));
    };
    source.addEventListener("guardian-tamper", onGuardianTamper);
    source.addEventListener("guardian-tamper-end", onGuardianTamperEnd);
    return () => {
      source.removeEventListener("agent-event", onAgentEvent);
      source.removeEventListener("guardian-tamper", onGuardianTamper);
      source.removeEventListener("guardian-tamper-end", onGuardianTamperEnd);
      source.close();
      setSseConnected(false);
    };
  }, [phase]);

  // Limpieza al salir de la pantalla principal o desmontar
  useEffect(() => {
    if (phase === "main") return;
    try {
      audioRef.current?.stop();
    } catch {
      /* ignorar */
    }
    audioRef.current = null;
    speakingRef.current = false;
    const capture = captureRef.current;
    captureRef.current = null;
    if (capture) {
      capture.stopManual();
      void capture.close();
    }
    if (recTimerRef.current) window.clearInterval(recTimerRef.current);
    if (recAutoStopRef.current) window.clearTimeout(recAutoStopRef.current);
    recTimerRef.current = null;
    recAutoStopRef.current = null;
    cancelNativeRecordingSafe();
    setRecording(false);
    setTranscribing(false);
    setStartingRec(false);
    setToolStatus(null);
    setOrbActivity("idle");
  }, [phase]);

  useEffect(
    () => () => {
      if (recTimerRef.current) window.clearInterval(recTimerRef.current);
      if (recAutoStopRef.current) window.clearTimeout(recAutoStopRef.current);
      if (hintTimerRef.current) window.clearTimeout(hintTimerRef.current);
      if (errorTimerRef.current) window.clearTimeout(errorTimerRef.current);
      cancelNativeRecordingSafe();
      try {
        audioRef.current?.stop();
      } catch {
        /* ignorar */
      }
      const capture = captureRef.current;
      if (capture) {
        capture.stopManual();
        void capture.close();
      }
    },
    [],
  );

  useEffect(() => {
    if (phase !== "main") return;
    messagesEndRef.current?.scrollIntoView({ block: "end" });
  }, [messages, toolStatus, phase]);

  async function handlePairSubmit() {
    const code = pairCodeInput.replace(/\D/g, "");
    if (code.length !== 6) {
      setPairError("Escribe el código de 6 dígitos que aparece en el PC.");
      return;
    }
    setPairBusy(true);
    setPairError(null);
    try {
      await completePair(code, pairNameInput.trim() || defaultDeviceName());
    } catch (error) {
      setPairError(error instanceof Error ? error.message : "No se pudo emparejar.");
      setPairBusy(false);
    }
  }

  async function speakOnPhone(text: string) {
    if (!ttsPhoneRef.current) return;
    const clean = cleanForSpeech(text);
    if (!clean) return;
    try {
      audioRef.current?.stop();
    } catch {
      /* ignorar */
    }
    audioRef.current = null;
    speakingRef.current = true;
    setOrbActivity("speaking");
    try {
      const speech = await remoteFetch<SpeechOut>("/remote-api/tts", {
        method: "POST",
        body: JSON.stringify({ text: clean.slice(0, 1800) }),
      });
      if (speakingRef.current) {
        audioRef.current = playAudioBase64(speech.audio_base64, speech.mime, () => {
          audioRef.current = null;
          speakingRef.current = false;
          if (!sendingRef.current) setOrbActivity("idle");
        });
      }
    } catch {
      speakingRef.current = false;
      if (!sendingRef.current) setOrbActivity("idle");
    }
  }

  async function sendCommand(rawText?: string) {
    const text = (rawText ?? input).trim();
    if (!text || sendingRef.current) return;
    setInput("");
    pushMessage("user", text);
    sendingRef.current = true;
    setSending(true);
    setToolStatus(null);
    setOrbActivity("thinking");
    try {
      const result = await remoteFetch<CommandResponse>("/remote-api/command", {
        method: "POST",
        body: JSON.stringify({ text }),
      });
      sendingRef.current = false;
      setSending(false);
      setToolStatus(null);
      if (result.cancelled) {
        pushMessage("system", "Tarea detenida, señor.");
        setOrbActivity("idle");
        return;
      }
      const reply = String(result.reply ?? "").trim() || "Listo, señor.";
      pushMessage("assistant", reply);
      // Si el PC ya pronuncia la frase con la voz de Jorge, no la repetimos con la voz del celular.
      if (!(result.voice && result.pc_voice !== false)) {
        await speakOnPhone(reply);
      }
      if (!speakingRef.current) setOrbActivity("idle");
    } catch (error) {
      sendingRef.current = false;
      setSending(false);
      setToolStatus(null);
      pushMessage("system", error instanceof Error ? error.message : "No se pudo enviar la orden.");
      setOrbActivity("error");
      if (errorTimerRef.current) window.clearTimeout(errorTimerRef.current);
      errorTimerRef.current = window.setTimeout(() => {
        setOrbActivity((prev) => (prev === "error" ? "idle" : prev));
      }, 2200);
    }
  }

  async function cancelTask() {
    try {
      const res = await remoteFetch<{ cancelled: boolean }>("/remote-api/cancel", { method: "POST" });
      showHint(res.cancelled ? "Tarea detenida." : "No había ninguna tarea en curso.");
    } catch (error) {
      showHint(error instanceof Error ? error.message : "No se pudo detener.");
    }
  }

  async function sendMedia(action: string) {
    try {
      const res = await remoteFetch<{ message?: string }>("/remote-api/media", {
        method: "POST",
        body: JSON.stringify({ action }),
      });
      showHint(res.message || "Hecho.");
    } catch (error) {
      showHint(error instanceof Error ? error.message : "No se pudo controlar la música.");
    }
  }

  async function toggleBass() {
    try {
      const res = await remoteFetch<{ enabled?: boolean; available?: boolean; message?: string }>(
        "/remote-api/bass",
        { method: "POST", body: JSON.stringify({ toggle: true }) },
      );
      setBassEnabled(res.enabled === true);
      setBassAvailable(res.available !== false);
      showHint(res.message || (res.enabled ? "Modo bajo activado." : "Modo bajo desactivado."));
    } catch (error) {
      showHint(error instanceof Error ? error.message : "No se pudo cambiar el modo bajo.");
    }
  }

  async function transcribeAndSendBase64(audioBase64: string) {
    setTranscribing(true);
    setOrbActivity("thinking");
    try {
      const { text } = await remoteFetch<{ text: string }>("/remote-api/transcribe", {
        method: "POST",
        body: JSON.stringify({ audioBase64, mime: "audio/wav" }),
      });
      const clean = String(text ?? "").trim();
      setTranscribing(false);
      if (!clean) {
        pushMessage("system", "No te entendí, señor. Intenta hablar más claro o un poco más cerca.");
        setOrbActivity("idle");
        return;
      }
      await sendCommand(clean);
    } catch (error) {
      setTranscribing(false);
      pushMessage("system", error instanceof Error ? error.message : "No se pudo transcribir el audio.");
      setOrbActivity("idle");
    }
  }

  function startRecordTimer() {
    setRecSeconds(0);
    setOrbActivity("listening");
    if (recTimerRef.current) window.clearInterval(recTimerRef.current);
    recTimerRef.current = window.setInterval(() => setRecSeconds((s) => s + 1), 1000);
    if (recAutoStopRef.current) window.clearTimeout(recAutoStopRef.current);
    recAutoStopRef.current = window.setTimeout(() => stopTalkingRef.current(), 20_000);
  }

  async function startTalking() {
    if (recording || startingRec || transcribing || sendingRef.current) return;
    if (hasNativeRecorder) {
      let started = false;
      try {
        started = Boolean(window.XarmanNative?.startRecording?.());
      } catch {
        started = false;
      }
      if (!started) {
        pushMessage(
          "system",
          "No se pudo iniciar el micrófono. Si Android pidió permiso, acéptalo y toca Hablar de nuevo; si no, revisa Ajustes → Aplicaciones → XARMAN → Permisos → Micrófono.",
        );
        setOrbActivity("idle");
        return;
      }
      setStartingRec(false);
      setRecording(true);
      startRecordTimer();
      return;
    }
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      pushMessage("system", "Para hablar por micrófono abre la versión HTTPS e instala el certificado XARMAN.");
      return;
    }
    setStartingRec(true);
    try {
      const capture = new VoiceCapture();
      await capture.ensureStarted(micConfigFrom(null));
      capture.startManual();
      captureRef.current = capture;
      setRecording(true);
      setStartingRec(false);
      startRecordTimer();
    } catch {
      setStartingRec(false);
      pushMessage(
        "system",
        "No se pudo abrir el micrófono del celular. Revisa el permiso de micrófono del navegador: icono de configuración junto a la dirección → Permisos → Micrófono → Permitir.",
      );
      setOrbActivity("idle");
    }
  }

  async function stopTalkingAndSend() {
    if (!recording) return;
    setRecording(false);
    if (recTimerRef.current) window.clearInterval(recTimerRef.current);
    if (recAutoStopRef.current) window.clearTimeout(recAutoStopRef.current);
    recTimerRef.current = null;
    recAutoStopRef.current = null;
    if (hasNativeRecorder) {
      let audioBase64 = "";
      try {
        audioBase64 = String(window.XarmanNative?.stopRecording?.() ?? "");
      } catch {
        audioBase64 = "";
      }
      if (!audioBase64 || audioBase64.length < 200) {
        pushMessage("system", "La grabación fue demasiado corta. Inténtalo de nuevo.");
        setOrbActivity("idle");
        return;
      }
      await transcribeAndSendBase64(audioBase64);
      return;
    }
    const capture = captureRef.current;
    captureRef.current = null;
    if (!capture) return;
    const wav = capture.stopManual();
    void capture.close();
    if (!wav) {
      pushMessage("system", "La grabación fue demasiado corta. Inténtalo de nuevo.");
      setOrbActivity("idle");
      return;
    }
    try {
      const audioBase64 = await blobToBase64(wav);
      await transcribeAndSendBase64(audioBase64);
    } catch (error) {
      pushMessage("system", error instanceof Error ? error.message : "No se pudo transcribir el audio.");
      setOrbActivity("idle");
    }
  }
  stopTalkingRef.current = () => {
    void stopTalkingAndSend();
  };

  async function authorizeGuardianFromPhone() {
    pushMessage("user", "Te autorizo");
    try {
      const result = await remoteFetch<CommandResponse>("/remote-api/command", {
        method: "POST",
        body: JSON.stringify({ text: "Te autorizo" }),
      });
      setGuardianAlarm(false);
      const reply = String(result.reply ?? "").trim() || "Autorización recibida, señor.";
      pushMessage("assistant", reply);
      await speakOnPhone(reply);
    } catch (error) {
      pushMessage("system", error instanceof Error ? error.message : "No se pudo autorizar.");
    }
  }

  if (phase === "boot") {
    return (
      <div className="remote-gate">
        <div className="remote-gate-orb">
          <HudCanvas state="idle" minimal />
        </div>
        <p className="remote-gate-foot">
          <Loader2 size={14} className="spin" /> Conectando con XARMAN…
        </p>
      </div>
    );
  }

  if (phase === "setup") {
    const pair = paramsRef.current.get("pair") ?? "";
    const securePort = paramsRef.current.get("https") ?? "4767";
    return (
      <div className="remote-gate remote-scroll">
        <div className="remote-gate-orb">
          <HudCanvas state="idle" minimal />
        </div>
        <h1 className="remote-gate-title">Conectar tu celular</h1>
        <p className="remote-gate-sub">XARMAN Remoto · configuración única</p>
        <div className="remote-gate-card">
          <div className="remote-step">
            <span className="remote-step-n">1</span>
            <div>
              <strong>Descarga el certificado de tu PC</strong>
              <p>Es un certificado local (solo vale en tu red). No sale de tu casa.</p>
              <a className="remote-btn primary" href="/remote/ca.crt" download="XARMAN-Local-CA.crt">
                <Download size={18} /> Descargar certificado
              </a>
            </div>
          </div>
          <div className="remote-step">
            <span className="remote-step-n">2</span>
            <div>
              <strong>Instálalo en tu Xiaomi</strong>
              <ol className="remote-steps-list">
                <li>Ajustes → Seguridad y privacidad (o Contraseñas y seguridad).</li>
                <li>Cifrado y credenciales → Instalar un certificado → Certificado de CA.</li>
                <li>Acepta el aviso y elige <code>XARMAN-Local-CA.crt</code> (Descargas).</li>
              </ol>
              <p className="remote-note">
                En HyperOS también puede estar en Ajustes → Contraseñas y seguridad → Privacidad →
                Certificados.
              </p>
            </div>
          </div>
          <div className="remote-step">
            <span className="remote-step-n">3</span>
            <div>
              <strong>Abre XARMAN seguro</strong>
              <p>
                Con el certificado instalado ya podrás hablarle por micrófono y añadirlo a tu
                pantalla de inicio.
              </p>
              <button
                type="button"
                className="remote-btn primary"
                onClick={() => {
                  const url = new URL(window.location.href);
                  url.protocol = "https:";
                  url.port = securePort;
                  url.searchParams.delete("setup");
                  if (pair) url.searchParams.set("pair", pair);
                  window.location.href = url.toString();
                }}
              >
                <ShieldCheck size={18} /> Abrir XARMAN seguro (HTTPS)
              </button>
            </div>
          </div>
        </div>
        <div className="remote-gate-actions">
          {pair ? (
            <button
              type="button"
              className="remote-btn ghost"
              disabled={pairBusy}
              onClick={async () => {
                setPairBusy(true);
                setPairError(null);
                try {
                  await completePair(pair, defaultDeviceName());
                } catch (error) {
                  setPairError(error instanceof Error ? error.message : "No se pudo emparejar.");
                  setPairBusy(false);
                }
              }}
            >
              {pairBusy ? <Loader2 size={16} className="spin" /> : <Smartphone size={16} />}{" "}
              Continuar sin voz (solo texto y botones)
            </button>
          ) : (
            <button type="button" className="remote-btn ghost" onClick={() => setPhase("pair")}>
              Ya tengo código: emparejar
            </button>
          )}
          {pairError && <p className="remote-error">{pairError}</p>}
        </div>
      </div>
    );
  }

  if (phase === "pair" || !me) {
    const isHttp = window.location.protocol === "http:";
    return (
      <div className="remote-gate">
        <div className="remote-gate-mark">X</div>
        <h1 className="remote-gate-title">XARMAN Remoto</h1>
        <p className="remote-gate-sub">Empareja este celular con tu PC</p>
        <form
          className="remote-gate-card remote-pair-form"
          onSubmit={(event) => {
            event.preventDefault();
            void handlePairSubmit();
          }}
        >
          <label className="remote-field">
            <span>Nombre del celular</span>
            <input
              value={pairNameInput}
              onChange={(event) => setPairNameInput(event.target.value)}
              maxLength={40}
              placeholder="Mi celular"
            />
          </label>
          <label className="remote-field">
            <span>Código de emparejamiento (6 dígitos en el PC)</span>
            <input
              value={pairCodeInput}
              onChange={(event) =>
                setPairCodeInput(event.target.value.replace(/\D/g, "").slice(0, 6))
              }
              inputMode="numeric"
              pattern="[0-9]*"
              autoComplete="one-time-code"
              placeholder="000000"
              className="remote-code-input"
            />
          </label>
          {pairError && <p className="remote-error">{pairError}</p>}
          <button
            type="submit"
            className="remote-btn primary"
            disabled={pairBusy || pairCodeInput.replace(/\D/g, "").length < 6}
          >
            {pairBusy ? <Loader2 size={18} className="spin" /> : <Smartphone size={18} />}{" "}
            Emparejar celular
          </button>
        </form>
        <p className="remote-gate-foot">
          El código aparece en el PC: Ajustes → Control remoto desde el celular.
        </p>
        {isHttp && (
          <button
            type="button"
            className="remote-link-btn"
            onClick={() => {
              const code = pairCodeInput.replace(/\D/g, "");
              window.location.href = `/m?setup=1${code ? `&pair=${encodeURIComponent(code)}` : ""}`;
            }}
          >
            ¿Primera vez? Instalar certificado para activar la voz
          </button>
        )}
      </div>
    );
  }

  const voiceSupported = hasNativeRecorder || Boolean(secureContext && navigator.mediaDevices?.getUserMedia);
  const busy = sending || Boolean(serverState?.busy);
  const hintLine =
    toolStatus ||
    hint ||
    (transcribing
      ? "Transcribiendo tu voz…"
      : recording
        ? "Grabando… pulsa «Detener y enviar» al terminar."
        : orbActivity === "thinking"
          ? "Pensando, señor…"
          : orbActivity === "acting"
            ? "Ejecutando en el PC…"
            : orbActivity === "speaking"
              ? "Respondiendo…"
              : orbActivity === "error"
                ? "Algo salió mal, señor."
                : "Listo, señor. Escribe, habla o usa los botones de música.");

  return (
    <div className="remote-app">
      <header className="remote-header">
        <div className="remote-brand">
          <span className="remote-brand-mark">X</span>
          <div>
            <strong>XARMAN</strong>
            <small>REMOTO · {me.device.name}</small>
          </div>
        </div>
        <div className="remote-header-right">
          <span className={`remote-conn ${connected ? "on" : "off"}`} title={connected ? "Conectado" : "Sin conexión"}>
            {connected ? <Wifi size={13} /> : <WifiOff size={13} />}
            {sseConnected ? "EN VIVO" : connected ? "CONECTADO" : "SIN RED"}
          </span>
          <button
            type="button"
            className="remote-icon-btn"
            title="Desemparejar este celular"
            onClick={handleLogout}
          >
            <LogOut size={16} />
          </button>
        </div>
      </header>

      <div className="remote-status-row">
        <span className={`remote-state-chip state-${orbActivity}`}>
          <span className="remote-state-dot" />
          {statusLabel(orbActivity)}
        </span>
        <span className="remote-app-version">PC v{me.app_version}</span>
      </div>

      {guardianAlarm && (
        <div className="remote-alarm-banner">
          <div className="remote-alarm-text">
            <strong>¡Me estás tocando sin autorización!</strong>
          </div>
          <button
            type="button"
            className="remote-alarm-btn"
            onClick={() => void authorizeGuardianFromPhone()}
          >
            Te autorizo
          </button>
        </div>
      )}

      {!isStandalone && !isNativeWrapper && (
        <div className="remote-install-row">
          {installPrompt ? (
            <button
              type="button"
              className="remote-install-btn"
              onClick={() => {
                const prompt = installPrompt;
                setInstallPrompt(null);
                void prompt
                  .prompt()
                  .then(() => prompt.userChoice)
                  .catch(() => undefined);
              }}
            >
              <Download size={15} /> Instalar XARMAN en el celular
            </button>
          ) : (
            <button
              type="button"
              className="remote-install-hint"
              onClick={() => setShowInstallHelp(true)}
            >
              <Smartphone size={14} /> ¿Cómo abrir XARMAN como app desde la pantalla de inicio?
            </button>
          )}
        </div>
      )}

      {showInstallHelp && (
        <div
          className="remote-sheet-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setShowInstallHelp(false);
          }}
        >
          <div className="remote-sheet" role="dialog" aria-modal="true">
            <h2>Dejar XARMAN en la pantalla de inicio</h2>
            <ol>
              <li>
                Abre esta misma página en <strong>Chrome</strong> o <strong>Brave</strong> (si
                la ves en el navegador de Xiaomi, copia la dirección y pégala en Chrome/Brave).
              </li>
              <li>
                Toca el menú <strong>⋮</strong> arriba a la derecha del navegador.
              </li>
              <li>
                Elige <strong>«Instalar app»</strong> o{" "}
                <strong>«Agregar a pantalla de inicio»</strong> (puede estar en «Añadir a…»).
              </li>
              <li>
                Confirma con el nombre <strong>XARMAN</strong>. Aparecerá el icono con la esfera
                en tu pantalla de inicio o en el cajón de aplicaciones.
              </li>
            </ol>
            <p className="remote-note">
              En Brave, «Agregar a pantalla de inicio» crea un acceso directo en la pantalla de
              inicio (revisa la última página o la carpeta de Brave). En Chrome crea una app
              instalada. También puedes descargar la app Android nativa de XARMAN:
            </p>
            <a
              className="remote-btn ghost"
              href="/remote/xarman.apk"
              download="XARMAN-Remoto.apk"
            >
              <Download size={16} /> Descargar app Android (APK)
            </a>
            <button
              type="button"
              className="remote-btn primary"
              onClick={() => setShowInstallHelp(false)}
            >
              Entendido
            </button>
          </div>
        </div>
      )}

      <div className="remote-orb-wrap">
        <HudCanvas state={orbActivity} />
      </div>

      <div className="remote-live-line">{hintLine}</div>

      <div className="remote-messages">
        {messages.length === 0 ? (
          <div className="remote-empty">
            Sin decir «Xarman»: aquí tus órdenes son directas. Prueba «cambia de canción» o usa
            los botones.
          </div>
        ) : (
          messages.map((line) => (
            <div key={line.id} className={`remote-msg ${line.role}`}>
              {line.text}
            </div>
          ))
        )}
        <div ref={messagesEndRef} />
      </div>

      <div className="remote-quick" aria-label="Controles rápidos de música">
        <button type="button" className="remote-quick-btn" title="Canción anterior" aria-label="Canción anterior" onClick={() => void sendMedia("previous")}>
          <SkipBack size={20} />
        </button>
        <button type="button" className="remote-quick-btn primary" title="Reproducir o pausar" aria-label="Reproducir o pausar" onClick={() => void sendMedia("play_pause")}>
          <Play size={20} />
        </button>
        <button type="button" className="remote-quick-btn" title="Siguiente canción" aria-label="Siguiente canción" onClick={() => void sendMedia("next")}>
          <SkipForward size={20} />
        </button>
        <span className="remote-quick-sep" />
        <button type="button" className="remote-quick-btn" title="Bajar volumen" aria-label="Bajar volumen" onClick={() => void sendMedia("volume_down")}>
          <Volume1 size={20} />
        </button>
        <button type="button" className="remote-quick-btn" title="Subir volumen" aria-label="Subir volumen" onClick={() => void sendMedia("volume_up")}>
          <Volume2 size={20} />
        </button>
        <button type="button" className="remote-quick-btn" title="Silenciar" aria-label="Silenciar" onClick={() => void sendMedia("mute")}>
          <VolumeX size={20} />
        </button>
        {bassAvailable && (
          <button
            type="button"
            className={`remote-quick-btn bass-btn ${bassEnabled ? "active" : ""}`}
            title={bassEnabled ? "Modo bajo activado (tocar para quitar)" : "Activar modo bajo (Bass Boost)"}
            aria-label="Alternar modo bajo"
            aria-pressed={bassEnabled}
            onClick={() => void toggleBass()}
          >
            <Waves size={20} />
          </button>
        )}
        {busy && (
          <button type="button" className="remote-stop-btn" title="Detener tarea" onClick={() => void cancelTask()}>
            <Square size={13} /> Detener
          </button>
        )}
      </div>

      {voiceSupported ? (
        <button
          type="button"
          className={`remote-talk-btn ${recording ? "recording" : ""} ${transcribing ? "busy" : ""}`}
          disabled={startingRec || transcribing || (sending && !recording)}
          onClick={() => {
            if (recording) void stopTalkingAndSend();
            else if (!transcribing) void startTalking();
          }}
        >
          {startingRec ? (
            <>
              <Loader2 size={20} className="spin" /> Abriendo micrófono…
            </>
          ) : transcribing ? (
            <>
              <Loader2 size={20} className="spin" /> Transcribiendo…
            </>
          ) : recording ? (
            <>
              <Square size={18} /> Detener y enviar · {recSeconds}s
            </>
          ) : (
            <>
              <Mic size={20} /> Hablar
            </>
          )}
        </button>
      ) : (
        <div className="remote-mic-note">
          Voz: abre esta página con HTTPS (instala el certificado XARMAN) o usa el micrófono del
          teclado de tu Xiaomi en el campo de texto.
        </div>
      )}

      <form
        className="remote-composer"
        onSubmit={(event) => {
          event.preventDefault();
          void sendCommand();
        }}
      >
        <input
          value={input}
          onChange={(event) => setInput(event.target.value)}
          placeholder="Escribe o dicta una orden…"
          enterKeyHint="send"
          autoComplete="off"
          autoCapitalize="sentences"
          spellCheck={false}
          disabled={transcribing}
        />
        <button
          type="submit"
          className="remote-send-btn"
          disabled={!input.trim() || sending}
          aria-label="Enviar orden"
        >
          {sending ? <Loader2 size={18} className="spin" /> : <ArrowUp size={20} />}
        </button>
      </form>
    </div>
  );
}
