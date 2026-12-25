import { useCallback, useEffect, useRef, useState } from "react";
import {
  Check,
  KeyRound,
  Loader2,
  Mic,
  Plus,
  Radio,
  SendHorizontal,
  Settings,
  ShieldAlert,
  Sparkles,
  Square,
  User,
  Volume2,
  VolumeX,
  Waves,
  Wifi,
  WifiOff,
  Wrench,
  X,
} from "lucide-react";
import HudCanvas from "./components/HudCanvas";
import PermissionModal from "./components/PermissionModal";
import SettingsModal, { type SettingsTab } from "./components/SettingsModal";
import { api, connectEventStream, errorMessage } from "./lib/api";
import {
  blobToBase64,
  cleanForSpeech,
  localTtsAvailable,
  playAudioBase64,
  speakLocal,
  type PlaybackHandle,
} from "./lib/audio";
import { VoiceCapture, micConfigFrom } from "./lib/voiceCapture";
import {
  buildVoiceAck,
  classifyConfirmation,
  extractWakeCommand,
  isIncompleteCommand,
  isLikelyEcho,
  isStopOnlyCommand,
  looksLikeDirectOrder,
} from "./lib/addressing";
import type {
  ActivityState,
  BassBoostStatus,
  ChatMessage,
  ChatReply,
  PermissionDecision,
  PermissionRequest,
  SettingsView,
  SpeakerCheck,
  ToolActivity,
} from "./lib/types";

const WELCOME_TEXT =
  "Sistemas en línea, señor. Soy Xarman, tu asistente personal. Puedo controlar tu PC, revisar tus archivos y ejecutar tareas por ti. ¿Qué desea que haga?";

function welcomeMessage(): ChatMessage {
  return {
    id: `welcome-${Date.now()}`,
    role: "assistant",
    content: WELCOME_TEXT,
    ts: Date.now(),
  };
}

const STATE_LABEL: Record<ActivityState, string> = {
  idle: "EN ESPERA",
  listening: "ESCUCHANDO",
  thinking: "PROCESANDO",
  acting: "EJECUTANDO",
  speaking: "HABLANDO",
  error: "ERROR",
};

const STATE_HINT: Record<ActivityState, string> = {
  idle: "Mantén pulsado el micrófono o escribe una orden, señor.",
  listening: "Habla ahora… suelta el micrófono para enviar.",
  thinking: "Analizando tu solicitud…",
  acting: "Trabajando en tu equipo…",
  speaking: "Respondiendo en voz alta…",
  error: "Algo salió mal. Revisa la consola.",
};

const TOOL_ACTION_LABELS: Record<string, string> = {
  open_url: "Abriendo página web",
  play_music: "Buscando y reproduciendo música",
  open_application: "Abriendo aplicación",
  close_application: "Cerrando aplicación",
  list_open_windows: "Revisando ventanas abiertas",
  manage_window: "Controlando ventanas",
  inspect_window: "Leyendo la interfaz",
  read_screen: "Leyendo la pantalla (OCR)",
  mouse_action: "Controlando el ratón",
  keyboard_action: "Enviando teclado",
  get_system_info: "Consultando el sistema",
  list_directory: "Revisando archivos",
  read_text_file: "Leyendo archivo",
  search_files: "Buscando archivos",
  write_text_file: "Guardando archivo",
  run_powershell: "Ejecutando comando",
  take_screenshot: "Tomando captura de pantalla",
  delegate_to_opencode: "Delegando tarea a OpenCode",
  remember_fact: "Guardando en memoria",
};

// Herramientas internas/de lectura: se narran solo si hay silencio para no saturar la voz.
const INTERNAL_TOOLS = new Set([
  "list_open_windows",
  "inspect_window",
  "read_screen",
  "get_system_info",
  "list_directory",
  "read_text_file",
  "search_files",
  "take_screenshot",
]);

function toolActionLabel(tool: string): string {
  return TOOL_ACTION_LABELS[tool] ?? `Ejecutando ${tool}`;
}

function uid(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function providerLabel(view: SettingsView | null): string {
  if (!view) return "—";
  return view.providers.find((p) => p.id === view.settings.provider)?.label ?? view.settings.provider;
}

function MessageContent({ content }: { content: string }) {
  const parts = content.split("```");
  return (
    <div className="msg-text">
      {parts.map((part, index) => {
        if (index % 2 === 1) {
          const body = part.replace(/^[\w+-]*\r?\n/, "");
          return (
            <pre className="code-block" key={index}>
              {body.replace(/\s+$/, "")}
            </pre>
          );
        }
        return <span key={index}>{part}</span>;
      })}
    </div>
  );
}

export default function App() {
  const [view, setView] = useState<SettingsView | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>(() => [welcomeMessage()]);
  const [activity, setActivity] = useState<ActivityState>("idle");
  const [busy, setBusy] = useState(false);
  const [input, setInput] = useState("");
  const [tools, setTools] = useState<ToolActivity[]>([]);
  const [permission, setPermission] = useState<PermissionRequest | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("settings");
  const [toast, setToast] = useState<string | null>(null);
  const [autoSpeak, setAutoSpeak] = useState<boolean>(
    () => localStorage.getItem("xarman.autospeak") !== "0",
  );
  const [handsFree, setHandsFree] = useState<boolean>(
    () => localStorage.getItem("xarman.handsfree") !== "0",
  );
  const [followupActive, setFollowupActive] = useState(false);
  const [pendingConfirm, setPendingConfirm] = useState(false);
  const [awaitingCommand, setAwaitingCommand] = useState(false);
  const [recording, setRecording] = useState(false);
  const [bass, setBass] = useState<BassBoostStatus | null>(null);
  const [guardianAlarm, setGuardianAlarm] = useState(false);
  const [connected, setConnected] = useState(true);
  const [loading, setLoading] = useState(true);

  const viewRef = useRef<SettingsView | null>(null);
  const busyRef = useRef(false);
  const autoSpeakRef = useRef(autoSpeak);
  const handsFreeRef = useRef(handsFree);
  const audioRef = useRef<PlaybackHandle | null>(null);
  const captureRef = useRef<VoiceCapture | null>(null);
  const manualWantedRef = useRef(false);
  const followupUntilRef = useRef(0);
  const followupTimerRef = useRef<number | null>(null);
  const pendingConfirmRef = useRef<{ command: string; expiresAt: number } | null>(null);
  const pendingTimerRef = useRef<number | null>(null);
  const awaitingCommandRef = useRef(false);
  const awaitingFragmentRef = useRef("");
  const awaitingTimerRef = useRef<number | null>(null);
  const lastUnclearAtRef = useRef(0);
  const toastTimer = useRef<number | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const sendRef = useRef<(text?: string, opts?: { voice?: boolean }) => void>(() => {});

  // Voz continua: barge-in, cola de interrupción y signos de vida hablados.
  const activityRef = useRef<ActivityState>("idle");
  const speechSeqRef = useRef(0);
  const audioPlayingRef = useRef(false);
  const spokenTextRef = useRef("");
  const lastVoiceAtRef = useRef(0);
  const lastProgressAtRef = useRef(0);
  const bargeInRef = useRef(false);
  const pendingCommandRef = useRef<{ text: string; voice: boolean } | null>(null);
  const progressTimerRef = useRef<number | null>(null);
  const progressPhraseIdxRef = useRef(0);
  const announceToolRef = useRef<(tool: string, argsSummary: string) => void>(() => {});

  useEffect(() => {
    viewRef.current = view;
  }, [view]);

  useEffect(() => {
    activityRef.current = activity;
  }, [activity]);

  // Mientras la alarma del guardián esté activa, el HUD/orbe debe seguir rojo
  // hasta que el dueño autorice desde el celular.
  useEffect(() => {
    if (guardianAlarm && activity !== "error") setActivity("error");
  }, [guardianAlarm, activity]);

  useEffect(() => {
    autoSpeakRef.current = autoSpeak;
    localStorage.setItem("xarman.autospeak", autoSpeak ? "1" : "0");
  }, [autoSpeak]);

  useEffect(() => {
    handsFreeRef.current = handsFree;
    localStorage.setItem("xarman.handsfree", handsFree ? "1" : "0");
  }, [handsFree]);

  // Envía el estado en vivo al servidor para el orbe flotante 3D.
  useEffect(() => {
    const payload = {
      activity,
      awaitingCommand,
      pendingConfirm,
      followupActive,
      handsFree,
      recording,
      wakeWord: view?.settings.wake_word || "Xarman",
    };
    const publish = () => {
      void api.pushLiveState(payload).catch(() => {
        /* el servidor puede estar reiniciándose */
      });
    };
    publish();
    const timer = window.setInterval(publish, 1500);
    return () => window.clearInterval(timer);
  }, [
    activity,
    awaitingCommand,
    pendingConfirm,
    followupActive,
    handsFree,
    recording,
    view?.settings.wake_word,
  ]);

  // Precarga las voces locales de Windows/Edge para el modo sin clave de OpenAI.
  useEffect(() => {
    if (!localTtsAvailable()) return;
    const load = () => window.speechSynthesis.getVoices();
    load();
    window.speechSynthesis.addEventListener("voiceschanged", load);
    return () => window.speechSynthesis.removeEventListener("voiceschanged", load);
  }, []);

  const showToast = useCallback((message: string) => {
    setToast(message);
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 4200);
  }, []);

  const refreshView = useCallback(async () => {
    const next = await api.getSettings();
    setView(next);
    viewRef.current = next;
  }, []);

  useEffect(() => {
    let cancelled = false;
    void api
      .getBassBoost()
      .then((status) => {
        if (!cancelled) setBass(status);
      })
      .catch(() => {
        /* Equalizer APO puede no estar instalado aún */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const toggleBass = useCallback(async () => {
    try {
      const next = await api.setBassBoost();
      setBass(next);
      showToast(
        next.enabled
          ? "Modo bajo activado: graves reforzados en todo el audio del PC."
          : "Modo bajo desactivado.",
      );
    } catch (error) {
      showToast(errorMessage(error));
    }
  }, [showToast]);

  const stopAudio = useCallback(() => {
    speechSeqRef.current++;
    audioRef.current?.stop();
    audioRef.current = null;
    audioPlayingRef.current = false;
  }, []);

  // Carga inicial: ajustes + historial persistente
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const next = await api.getSettings();
        if (!cancelled) {
          setView(next);
          viewRef.current = next;
        }
        const history = await api.getHistory().catch(() => []);
        if (!cancelled && Array.isArray(history) && history.length > 0) {
          const restored: ChatMessage[] = history
            .filter(
              (m) =>
                m &&
                (m.role === "user" || m.role === "assistant") &&
                typeof m.content === "string" &&
                m.content.trim(),
            )
            .map((m, i) => ({
              id: `hist-${i}`,
              role: m.role as "user" | "assistant",
              content: m.content,
              ts: Date.now() + i,
            }));
          if (restored.length > 0) setMessages(restored);
        }
      } catch (error) {
        if (!cancelled) showToast(errorMessage(error));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [showToast]);

  // Eventos en tiempo real del agente (SSE)
  useEffect(() => {
    const disconnect = connectEventStream({
      onConnectionChange: setConnected,
      onPermissionRequest: (request) => setPermission(request),
      onPermissionResolved: (payload) =>
        setPermission((prev) => (prev && prev.id === payload.id ? null : prev)),
      onRemoteCommand: (payload) => {
        const text = String(payload.text ?? "").trim();
        if (!text) return;
        setMessages((prev) => [
          ...prev.slice(-39),
          {
            id: `remote-user-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            role: "user",
            content: text,
            ts: Date.now(),
            meta: payload.device_name ? `Celular · ${payload.device_name}` : "Celular",
          },
        ]);
      },
      onRemoteReply: (payload) => {
        if (payload.error) {
          showToast(`Celular: ${payload.error}`);
          setActivity((prev) => (prev === "thinking" || prev === "acting" ? "idle" : prev));
          return;
        }
        const reply = String(payload.reply ?? "").trim();
        if (payload.cancelled || !reply) return;
        setMessages((prev) => [
          ...prev.slice(-39),
          {
            id: `remote-assistant-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            role: "assistant",
            content: reply,
            ts: Date.now(),
            meta: "Celular",
          },
        ]);
        if (payload.pc_voice) {
          // El backend reproduce la voz en los altavoces del PC de forma nativa
          // (funciona aunque la ventana esté minimizada o sin interacción).
          setActivity("speaking");
        } else {
          setActivity((prev) => (prev === "thinking" || prev === "acting" ? "idle" : prev));
        }
      },
      onRemoteVoiceDone: () => {
        if (!audioPlayingRef.current) {
          setActivity((prev) => (prev === "speaking" ? "idle" : prev));
        }
      },
      onGuardianTamper: () => {
        setGuardianAlarm(true);
        setActivity("error");
      },
      onGuardianTamperEnd: () => {
        setGuardianAlarm(false);
        setActivity((prev) => (prev === "error" ? "idle" : prev));
      },
      onAgentEvent: (event) => {
        if (event.kind === "status" && event.status === "thinking") {
          setActivity("thinking");
        } else if (event.kind === "tool_call" && event.id) {
          const id = event.id;
          setActivity("acting");
          // En modo discreto desde el celular no se narran las herramientas en voz alta.
          if (!event.quiet) {
            announceToolRef.current(event.tool ?? "", event.args_summary ?? "");
          }
          setTools((prev) => [
            ...prev.slice(-7),
            {
              id,
              tool: event.tool ?? "",
              argsSummary: event.args_summary ?? "",
              status: "running",
            },
          ]);
        } else if (event.kind === "tool_result" && event.id) {
          const id = event.id;
          setTools((prev) =>
            prev.map((t) =>
              t.id === id
                ? {
                    ...t,
                    status:
                      event.decision === "denied" || event.decision === "timeout"
                        ? "denied"
                        : event.ok
                          ? "ok"
                          : "error",
                    summary: event.summary,
                    decision: event.decision,
                  }
                : t,
            ),
          );
          setActivity((prev) => (prev === "acting" ? "thinking" : prev));
        } else if (event.kind === "error") {
          setActivity("error");
        } else if (event.kind === "done") {
          setActivity((prev) => (prev === "thinking" || prev === "acting" ? "idle" : prev));
        }
      },
    });
    return disconnect;
  }, []);

  const speakReply = useCallback(
    async (text: string, voiceOverride?: string) => {
      const current = viewRef.current;
      const clean = cleanForSpeech(text);
      if (!clean || !current?.settings.voice_enabled) {
        setActivity("idle");
        return;
      }
      stopAudio();
      const seq = speechSeqRef.current;
      spokenTextRef.current = clean;
      setActivity("speaking");

      const finish = () => {
        if (speechSeqRef.current !== seq) return;
        audioRef.current = null;
        audioPlayingRef.current = false;
        setActivity((prev) => (prev === "speaking" ? "idle" : prev));
      };

      const startPlayback = (handle: PlaybackHandle) => {
        if (speechSeqRef.current !== seq) return;
        audioPlayingRef.current = true;
        lastVoiceAtRef.current = Date.now();
        audioRef.current = handle;
      };

      // El backend usa OpenAI si hay clave o la voz local de Windows (SAPI) si no.
      // Si el backend falla, se intenta la voz del navegador como último recurso.
      try {
        const speech = await api.synthesizeSpeech(clean, voiceOverride);
        if (speechSeqRef.current !== seq) return;
        startPlayback(playAudioBase64(speech.audio_base64, speech.mime, finish));
        return;
      } catch (error) {
        if (speechSeqRef.current !== seq) return;
        if (localTtsAvailable()) {
          startPlayback(speakLocal(clean, voiceOverride || current.settings.voice_name, finish));
          return;
        }
        showToast(errorMessage(error));
        finish();
      }
    },
    [showToast, stopAudio],
  );

  /** Voz breve de progreso (acuses, «buscando…», «un momento…») sin cambiar el estado del HUD. */
  const speakProgress = useCallback(
    (text: string, opts: { force?: boolean; interrupt?: boolean } = {}) => {
      const current = viewRef.current;
      const clean = cleanForSpeech(text);
      if (!clean || !current?.settings.voice_enabled || !autoSpeakRef.current) return;
      const now = Date.now();
      if (!opts.force && now - lastProgressAtRef.current < 1600) return;
      if (audioPlayingRef.current && !opts.interrupt) return;
      stopAudio();
      lastProgressAtRef.current = now;
      const seq = speechSeqRef.current;
      spokenTextRef.current = clean;

      const finish = () => {
        if (speechSeqRef.current !== seq) return;
        audioRef.current = null;
        audioPlayingRef.current = false;
      };
      const startPlayback = (handle: PlaybackHandle) => {
        if (speechSeqRef.current !== seq) return;
        audioPlayingRef.current = true;
        lastVoiceAtRef.current = Date.now();
        audioRef.current = handle;
      };

      void (async () => {
        try {
          const speech = await api.synthesizeSpeech(clean);
          if (speechSeqRef.current !== seq) return;
          startPlayback(playAudioBase64(speech.audio_base64, speech.mime, finish));
        } catch {
          if (speechSeqRef.current !== seq) return;
          if (localTtsAvailable()) {
            startPlayback(speakLocal(clean, current.settings.voice_name, finish));
          }
        }
      })();
    },
    [stopAudio],
  );

  const stopProgressTicker = useCallback(() => {
    if (progressTimerRef.current) {
      window.clearInterval(progressTimerRef.current);
      progressTimerRef.current = null;
    }
  }, []);

  /** Toma la orden pendiente de interrupción (si la hay) y limpia la cola. */
  const takePendingCommand = useCallback((): { text: string; voice: boolean } | null => {
    const pending = pendingCommandRef.current;
    pendingCommandRef.current = null;
    return pending;
  }, []);

  /** Si XARMAN tarda mucho en pensar o ejecutar, avisa cada pocos segundos de que sigue en ello. */
  const startProgressTicker = useCallback(() => {
    stopProgressTicker();
    lastVoiceAtRef.current = Date.now();
    progressPhraseIdxRef.current = 0;
    const phrases = [
      "Un momento, señor…",
      "Sigo trabajando en ello, señor…",
      "Ya casi está, señor…",
    ];
    progressTimerRef.current = window.setInterval(() => {
      if (!busyRef.current) return;
      if (pendingConfirmRef.current || awaitingCommandRef.current) return;
      if (bargeInRef.current || manualWantedRef.current) return;
      if (audioPlayingRef.current) return;
      if (Date.now() - lastVoiceAtRef.current < 5000) return;
      const phrase = phrases[progressPhraseIdxRef.current % phrases.length];
      progressPhraseIdxRef.current++;
      speakProgress(phrase, { force: true });
    }, 1500);
  }, [speakProgress, stopProgressTicker]);

  /** Narra brevemente la acción que el agente está ejecutando (signos de vida). */
  const announceTool = useCallback(
    (tool: string, argsSummary: string) => {
      if (tool === "remember_fact") return;
      if (audioPlayingRef.current) return;
      const quietMs = Date.now() - lastVoiceAtRef.current;
      const internal = INTERNAL_TOOLS.has(tool);
      // Las acciones visibles se narran casi de inmediato; las lecturas internas solo si hay silencio.
      if (internal ? quietMs < 3200 : quietMs < 900) return;
      let args: Record<string, unknown> = {};
      try {
        const parsed = JSON.parse(argsSummary || "{}");
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          args = parsed as Record<string, unknown>;
        }
      } catch {
        args = {};
      }
      const str = (key: string): string =>
        typeof args[key] === "string" ? String(args[key]).trim() : "";
      let phrase: string;
      switch (tool) {
        case "open_application":
          phrase = str("name")
            ? `Buscando y abriendo ${str("name").slice(0, 40)}, señor.`
            : "Buscando la aplicación, señor.";
          break;
        case "open_url":
          phrase = "Abriendo la página, señor.";
          break;
        case "play_music":
          phrase = str("query")
            ? `Buscando ${str("query").slice(0, 40)} en YouTube, señor.`
            : "Buscando música en YouTube, señor.";
          break;
        case "manage_window": {
          const action = str("action") || "focus";
          if (action === "close") phrase = "Cerrando la ventana, señor.";
          else if (action === "minimize") phrase = "Minimizando la ventana, señor.";
          else if (action === "maximize") phrase = "Maximizando la ventana, señor.";
          else phrase = "Cambiando de ventana, señor.";
          break;
        }
        case "mouse_action":
          phrase = (str("action") || "click").includes("click")
            ? "Haciendo clic, señor."
            : "Moviendo el ratón, señor.";
          break;
        case "keyboard_action":
          phrase =
            (str("action") || "").toLowerCase() === "type"
              ? "Escribiendo, señor."
              : "Pulsando teclas, señor.";
          break;
        case "run_powershell":
          phrase = "Ejecutando el comando, señor.";
          break;
        case "close_application":
          phrase = "Cerrando la aplicación, señor.";
          break;
        case "write_text_file":
          phrase = "Guardando el archivo, señor.";
          break;
        case "list_open_windows":
          phrase = "Revisando las ventanas abiertas, señor.";
          break;
        case "inspect_window":
          phrase = "Revisando la ventana, señor.";
          break;
        case "read_screen":
          phrase = "Leyendo la pantalla, señor.";
          break;
        case "get_system_info":
          phrase = "Consultando el sistema, señor.";
          break;
        case "list_directory":
          phrase = "Revisando la carpeta, señor.";
          break;
        case "read_text_file":
          phrase = "Leyendo el archivo, señor.";
          break;
        case "search_files":
          phrase = "Buscando archivos, señor.";
          break;
        case "take_screenshot":
          phrase = "Tomando una captura de pantalla, señor.";
          break;
        case "delegate_to_opencode":
          phrase = "Delegando la tarea a OpenCode, señor.";
          break;
        default:
          phrase = `${toolActionLabel(tool)}, señor.`;
          break;
      }
      speakProgress(phrase, { force: true });
    },
    [speakProgress],
  );
  announceToolRef.current = announceTool;

  /** Aviso hablado cuando se detectó voz pero la transcripción llegó vacía (con enfriamiento). */
  const speakNotUnderstood = useCallback(() => {
    const now = Date.now();
    if (now - lastUnclearAtRef.current < 8000) {
      setActivity("idle");
      return;
    }
    lastUnclearAtRef.current = now;
    setActivity("idle");
    void speakReply("No entendí lo que dijiste, señor.");
  }, [speakReply]);

  const clearPendingConfirm = useCallback(() => {
    pendingConfirmRef.current = null;
    if (pendingTimerRef.current) {
      window.clearTimeout(pendingTimerRef.current);
      pendingTimerRef.current = null;
    }
    setPendingConfirm(false);
  }, []);

  const clearFollowupWindow = useCallback(() => {
    followupUntilRef.current = 0;
    if (followupTimerRef.current) {
      window.clearTimeout(followupTimerRef.current);
      followupTimerRef.current = null;
    }
    setFollowupActive(false);
  }, []);

  const openFollowupWindow = useCallback((force = false) => {
    const settings = viewRef.current?.settings;
    if (!settings) return;
    if (!force && settings.addressing_mode !== "followup") return;
    const seconds = Math.min(120, Math.max(5, settings.followup_seconds || 25));
    const ms = seconds * 1000;
    followupUntilRef.current = Date.now() + ms;
    setFollowupActive(true);
    if (followupTimerRef.current) window.clearTimeout(followupTimerRef.current);
    followupTimerRef.current = window.setTimeout(() => {
      followupUntilRef.current = 0;
      followupTimerRef.current = null;
      setFollowupActive(false);
    }, ms);
  }, []);

  const clearAwaitingCommand = useCallback(() => {
    awaitingCommandRef.current = false;
    awaitingFragmentRef.current = "";
    if (awaitingTimerRef.current) {
      window.clearTimeout(awaitingTimerRef.current);
      awaitingTimerRef.current = null;
    }
    setAwaitingCommand(false);
  }, []);

  /**
   * Tras decir «Xarman» o una frase a medias espera la orden del usuario:
   *  - Solo el nombre: responde «¿Sí, señor?» de inmediato y queda armado para
   *    captar la orden siguiente (sin clasificador ni palabra de activación).
   *  - Frase incompleta («necesito que…»): espera en silencio hasta que complete.
   */
  const beginAwaitingCommand = useCallback(
    (fragment: string) => {
      const cleanFragment = fragment.trim();
      awaitingCommandRef.current = true;
      awaitingFragmentRef.current = cleanFragment;
      setAwaitingCommand(true);
      setActivity("listening");
      if (awaitingTimerRef.current) window.clearTimeout(awaitingTimerRef.current);
      const rawSeconds = viewRef.current?.settings.wake_wait_seconds ?? 8;
      const waitSeconds = Math.min(30, Math.max(2, Math.round(rawSeconds)));
      const listenWindowMs = Math.max(12_000, waitSeconds * 2 * 1000);

      const armListenWindow = () => {
        if (awaitingTimerRef.current) window.clearTimeout(awaitingTimerRef.current);
        awaitingTimerRef.current = window.setTimeout(() => {
          awaitingTimerRef.current = null;
          if (!awaitingCommandRef.current) return;
          awaitingCommandRef.current = false;
          awaitingFragmentRef.current = "";
          setAwaitingCommand(false);
          setActivity("idle");
        }, listenWindowMs);
      };

      if (!cleanFragment) {
        // Llamó a XARMAN sin orden todavía: responder de inmediato y seguir listo.
        armListenWindow();
        void speakReply("¿Sí, señor?");
        return;
      }

      // Frase a medias: silencio mientras completa; si no completa, preguntar y seguir listo.
      awaitingTimerRef.current = window.setTimeout(() => {
        awaitingTimerRef.current = null;
        if (!awaitingCommandRef.current) return;
        awaitingFragmentRef.current = "";
        armListenWindow();
        void speakReply("¿Sí, señor?");
      }, waitSeconds * 1000);
    },
    [speakReply],
  );

  const executeCommand = useCallback(
    (command: string) => {
      const clean = command.trim();
      if (!clean) return;
      clearPendingConfirm();
      clearAwaitingCommand();
      setInput("");
      sendRef.current(clean, { voice: true });
    },
    [clearAwaitingCommand, clearPendingConfirm],
  );

  /** Detiene la tarea/voz actual sin enviar una orden nueva (p. ej. «detente», «no»). */
  const stopCurrentTask = useCallback(() => {
    stopProgressTicker();
    stopAudio();
    clearAwaitingCommand();
    pendingCommandRef.current = null;
    if (busyRef.current) {
      void api.cancelChat().catch(() => {
        /* ignorar */
      });
    }
    setActivity("idle");
  }, [clearAwaitingCommand, stopAudio, stopProgressTicker]);

  const askConfirmation = useCallback(
    (command: string) => {
      clearPendingConfirm();
      const waitMs = 12_000;
      pendingConfirmRef.current = { command, expiresAt: Date.now() + waitMs };
      setPendingConfirm(true);
      pendingTimerRef.current = window.setTimeout(() => {
        pendingConfirmRef.current = null;
        pendingTimerRef.current = null;
        setPendingConfirm(false);
      }, waitMs);
      setActivity("idle");
      void speakReply("¿Te refieres a mí, señor?");
    },
    [clearPendingConfirm, speakReply],
  );

  const runSend = useCallback(
    async (text: string, opts?: { voice?: boolean }) => {
      if (!text || busyRef.current) return;
      busyRef.current = true;
      setBusy(true);
      setTools([]);
      clearPendingConfirm();
      clearAwaitingCommand();
      pendingCommandRef.current = null;
      stopAudio();
      setMessages((prev) => [...prev, { id: uid(), role: "user", content: text, ts: Date.now() }]);
      setActivity("thinking");
      startProgressTicker();
      let ackTimer: number | null = null;
      // Órdenes de decir/repetir texto: no agregar acuses hablados («Entendido, señor»);
      // solo debe oírse la frase solicitada.
      const literalSay =
        /["'“”‘’«»`]/.test(text) ||
        /^\s*(?:(?:oye|hola|xarman|xarma|por\s+favor)[\s,]+)*(?:(?:quiero|necesito|me\s+gustar[ií]a|puedes|podr[ií]as)\s+)?(?:que\s+)?(?:me\s+)?(?:diga|digas|digan|digame|d[ií]game|dime|dices|dice|decime|dec[ií]|di|repite|repitas|repitan|repetir|pronuncia|pronuncies|pronunciar|recita|recites|recitar|lee|leas|leer|decir)\b/i.test(
          text,
        );
      if (opts?.voice && !literalSay) {
        const ack = buildVoiceAck(text);
        ackTimer = window.setTimeout(() => {
          ackTimer = null;
          if (busyRef.current) speakProgress(ack, { force: true, interrupt: true });
        }, 250);
      }
      try {
        let reply: ChatReply | null = null;
        let lastError: unknown = null;
        for (let attempt = 0; attempt < 4; attempt++) {
          try {
            reply = await api.chatSend(text);
            lastError = null;
            break;
          } catch (error) {
            lastError = error;
            const msg = errorMessage(error);
            // Si el servidor aún está terminando de cancelar la tarea anterior, reintentamos.
            if (attempt < 3 && /ya está procesando/i.test(msg)) {
              await new Promise((resolve) => window.setTimeout(resolve, 300));
              continue;
            }
            break;
          }
        }
        if (lastError) throw lastError;
        if (!reply) throw new Error("Sin respuesta del núcleo local.");
        if (ackTimer !== null) {
          window.clearTimeout(ackTimer);
          ackTimer = null;
        }
        stopProgressTicker();
        if (reply.cancelled) {
          // Tarea interrumpida por el usuario: no se muestra respuesta ni se habla.
          return;
        }
        setMessages((prev) => [
          ...prev,
          {
            id: uid(),
            role: "assistant",
            content: reply.reply,
            ts: Date.now(),
            meta: `${reply.provider} · ${reply.model} · ${reply.steps} paso(s)`,
          },
        ]);
        // Tras cada respuesta se abre (en modo Seguimiento) la ventana de conversación.
        openFollowupWindow();
        if (pendingCommandRef.current) {
          // Ya llegó una orden nueva mientras terminaba: no hablar la respuesta vieja.
          return;
        }
        const shouldSpeak =
          autoSpeakRef.current && Boolean(viewRef.current?.settings.voice_enabled);
        if (shouldSpeak) {
          await speakReply(reply.reply, reply.voice);
        } else {
          setActivity("idle");
        }
      } catch (error) {
        stopProgressTicker();
        if (!pendingCommandRef.current) {
          const msg = errorMessage(error);
          setMessages((prev) => [
            ...prev,
            { id: uid(), role: "assistant", content: msg, ts: Date.now(), error: true },
          ]);
          setActivity("error");
          window.setTimeout(() => setActivity((prev) => (prev === "error" ? "idle" : prev)), 4500);
        }
      } finally {
        if (ackTimer !== null) {
          window.clearTimeout(ackTimer);
          ackTimer = null;
        }
        stopProgressTicker();
        busyRef.current = false;
        setBusy(false);
        const next = takePendingCommand();
        if (next) {
          window.setTimeout(() => sendRef.current(next.text, { voice: next.voice }), 70);
        }
      }
    },
    [
      clearAwaitingCommand,
      clearPendingConfirm,
      openFollowupWindow,
      speakProgress,
      speakReply,
      startProgressTicker,
      stopAudio,
      stopProgressTicker,
      takePendingCommand,
    ],
  );

  function handleSend(override?: string, opts?: { voice?: boolean }) {
    const text = (override ?? input).trim();
    if (!text) return;
    // Si hay una pregunta de confirmación pendiente, un "sí"/"no" escrito también la responde.
    if (pendingConfirmRef.current && classifyConfirmation(text) !== "unknown") {
      setInput("");
      void processVadText(text);
      return;
    }
    setInput("");
    if (busyRef.current) {
      // Interrumpir la tarea actual y ejecutar esta orden apenas termine de cancelarse.
      pendingCommandRef.current = { text, voice: Boolean(opts?.voice) };
      stopProgressTicker();
      stopAudio();
      clearPendingConfirm();
      setActivity("listening");
      void api.cancelChat().catch(() => {
        /* si ya no hay tarea activa, runSend la enviará igual al terminar */
      });
      return;
    }
    void runSend(text, opts);
  }
  sendRef.current = handleSend;

  // -------------------------------------------------------------------------
  // Voz: push-to-talk (botón o Ctrl+Espacio) + manos libres con VAD
  // -------------------------------------------------------------------------
  const getCapture = useCallback(async (): Promise<VoiceCapture> => {
    const config = micConfigFrom(viewRef.current?.settings);
    if (!captureRef.current) captureRef.current = new VoiceCapture();
    await captureRef.current.ensureStarted(config);
    return captureRef.current;
  }, []);

  /** ¿Está activa la verificación de voz (huella registrada + modelo listo)? */
  const speakerGateActive = useCallback((): boolean => {
    const current = viewRef.current;
    return Boolean(
      current?.settings.speaker_id_enabled &&
        current?.speaker?.enrolled &&
        current?.speaker?.model_ready,
    );
  }, []);

  const analyzeWav = useCallback(
    async (
      wav: Blob,
      verifySpeaker: boolean,
    ): Promise<{ text: string; speaker: SpeakerCheck | null }> => {
      const base64 = await blobToBase64(wav);
      const [transcription, speaker] = await Promise.all([
        api.transcribeAudio(base64, "audio/wav"),
        verifySpeaker
          ? api.verifySpeaker(base64).catch(() => null)
          : Promise.resolve(null),
      ]);
      return { text: (transcription.text ?? "").trim(), speaker };
    },
    [],
  );

  const transcribeWav = useCallback(
    async (wav: Blob): Promise<string> => (await analyzeWav(wav, false)).text,
    [analyzeWav],
  );

  /**
   * Decide qué hacer con una frase escuchada en manos libres:
   *  - Confirmación pendiente ("¿Te refieres a mí?") → sí / no.
   *  - Modo libre → se envía todo.
   *  - Palabra de activación ("Xarman…") → se ejecuta directo.
   *  - Ventana de seguimiento → clasificador semántico sin herramientas: SI / NO / DUDA.
   *  - Fuera de ventana → se descarta localmente (no se envía a ningún modelo).
   */
  const processVadText = useCallback(
    async (rawText: string, opts?: { barge?: boolean }) => {
      const text = rawText.trim();
      if (!text) {
        setActivity("idle");
        return;
      }
      const settings = viewRef.current?.settings;
      const mode = settings?.addressing_mode ?? "followup";
      const wakeWord = settings?.wake_word || "Xarman";

      // 1) Respondiendo a "¿Te refieres a mí, señor?"
      const pending = pendingConfirmRef.current;
      if (pending && pending.expiresAt > Date.now()) {
        const wake = extractWakeCommand(text, wakeWord);
        if (wake.matched) {
          if (wake.command) {
            clearPendingConfirm();
            executeCommand(wake.command);
          } else {
            setActivity("idle");
          }
          return;
        }
        const answer = classifyConfirmation(text);
        if (answer === "yes") {
          const command = pending.command;
          clearPendingConfirm();
          executeCommand(command);
          return;
        }
        if (answer === "no") {
          clearPendingConfirm();
          setActivity("idle");
          return;
        }
        // Respuesta no concluyente: pedimos una respuesta clara y seguimos esperando.
        setActivity("idle");
        void speakReply("¿Sí o no, señor?");
        return;
      } else if (pending) {
        clearPendingConfirm();
      }

      // 1.5) Esperando la orden tras «Xarman» (o la continuación de una frase incompleta).
      // Todo lo que diga el usuario aquí se toma directamente como orden, sin clasificador.
      if (awaitingCommandRef.current) {
        const wake = extractWakeCommand(text, wakeWord);
        if (wake.matched) {
          if (!wake.command || isIncompleteCommand(wake.command)) {
            beginAwaitingCommand(wake.command);
            return;
          }
          executeCommand(wake.command);
          return;
        }
        if (isStopOnlyCommand(text)) {
          clearAwaitingCommand();
          setActivity("idle");
          return;
        }
        const combined = `${awaitingFragmentRef.current} ${text}`.trim();
        if (isIncompleteCommand(combined)) {
          // Aún sigue incompleta: seguimos esperando sin responder.
          beginAwaitingCommand(combined);
          return;
        }
        executeCommand(combined);
        return;
      }

      // 1.7) Alguien habló mientras XARMAN hablaba o ejecutaba: decidir si va dirigido a él.
      if (opts?.barge) {
        if (isStopOnlyCommand(text)) {
          stopCurrentTask();
          return;
        }
        const wake = extractWakeCommand(text, wakeWord);
        if (wake.matched) {
          stopAudio();
          if (!wake.command || isIncompleteCommand(wake.command)) {
            beginAwaitingCommand(wake.command);
            return;
          }
          executeCommand(wake.command);
          return;
        }
        try {
          const { decision } = await api.gateClassify(text);
          if (decision === "si" || (decision === "duda" && looksLikeDirectOrder(text))) {
            stopAudio();
            executeCommand(text);
            return;
          }
          // Voz ajena (TV, otra persona, conversación de fondo): no era para XARMAN; sigue igual.
          return;
        } catch {
          return;
        }
      }

      // 2) Modo libre (solo para pruebas): todo se envía al agente.
      if (mode === "free") {
        executeCommand(text);
        return;
      }

      // 3) Palabra de activación explícita al inicio o al final de la frase.
      const wake = extractWakeCommand(text, wakeWord);
      if (wake.matched) {
        if (wake.command && !isIncompleteCommand(wake.command)) {
          executeCommand(wake.command);
          return;
        }
        // Solo dijo el nombre (o la frase quedó a medias): esperar sin interrumpir.
        beginAwaitingCommand(wake.command);
        return;
      }

      // 4) Sin palabra de activación: solo válido dentro de la ventana de seguimiento.
      const inFollowup = followupUntilRef.current > Date.now();
      if (!inFollowup) {
        // No va dirigido a XARMAN (o modo estricto): se descarta en silencio.
        setActivity("idle");
        return;
      }

      // 5) Ventana activa: clasificador semántico SIN herramientas.
      try {
        const { decision } = await api.gateClassify(text);
        if (decision === "si") {
          executeCommand(text);
        } else if (decision === "duda") {
          askConfirmation(text);
        } else {
          // NO: conversación ajena; se ignora en silencio.
          setActivity("idle");
        }
      } catch (error) {
        showToast(errorMessage(error));
        setActivity("idle");
      }
    },
    [
      askConfirmation,
      beginAwaitingCommand,
      clearAwaitingCommand,
      clearPendingConfirm,
      executeCommand,
      openFollowupWindow,
      showToast,
      speakReply,
      stopAudio,
      stopCurrentTask,
    ],
  );

  const startManualTalk = useCallback(async () => {
    manualWantedRef.current = true;
    stopAudio();
    try {
      const capture = await getCapture();
      if (!manualWantedRef.current) return;
      capture.stopVad();
      capture.startManual();
      setRecording(true);
      setActivity("listening");
    } catch {
      manualWantedRef.current = false;
      showToast(
        "No se pudo acceder al micrófono. Revisa los permisos de micrófono en Windows/Edge.",
      );
      setActivity((p) => (p === "listening" ? "idle" : p));
    }
  }, [getCapture, showToast, stopAudio]);

  const stopManualTalk = useCallback(() => {
    manualWantedRef.current = false;
    const capture = captureRef.current;
    if (!capture) return;
    const wav = capture.stopManual();
    setRecording(false);
    if (!wav) {
      setActivity((p) => (p === "listening" ? "idle" : p));
      return;
    }
    setActivity("thinking");
    void (async () => {
      try {
        const text = await transcribeWav(wav);
        if (!text) {
          speakNotUnderstood();
          return;
        }
        // Pulsar el micrófono implica intención directa; si hay una confirmación
        // pendiente, la respuesta se procesa como tal.
        if (pendingConfirmRef.current) {
          await processVadText(text);
        } else {
          executeCommand(text);
        }
      } catch (error) {
        showToast(errorMessage(error));
        setActivity((p) => (p === "thinking" ? "idle" : p));
      }
    })();
  }, [
    executeCommand,
    processVadText,
    showToast,
    speakNotUnderstood,
    transcribeWav,
  ]);

  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (ev.ctrlKey && ev.code === "Space" && !settingsOpen && !permission) {
        ev.preventDefault();
        if (recording) stopManualTalk();
        else void startManualTalk();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [permission, recording, settingsOpen, startManualTalk, stopManualTalk]);

  // Libera el micrófono cuando no se está usando.
  useEffect(() => {
    if (!handsFree && !recording && !manualWantedRef.current) {
      const capture = captureRef.current;
      captureRef.current = null;
      if (capture) void capture.close();
    }
  }, [handsFree, recording]);

  // Reanuda el AudioContext con el primer clic/tecla si el navegador lo suspendió.
  useEffect(() => {
    const resume = () => void captureRef.current?.resume();
    window.addEventListener("pointerdown", resume);
    window.addEventListener("keydown", resume);
    return () => {
      window.removeEventListener("pointerdown", resume);
      window.removeEventListener("keydown", resume);
    };
  }, []);

  // Manos libres: VAD siempre activo mientras no se grabe manualmente ni haya modales,
  // para poder interrumpir (barge-in) mientras XARMAN piensa, ejecuta o habla.
  const canListenVad = handsFree && !loading && !recording && !settingsOpen && !permission;
  const micSetupKey = [
    view?.settings.mic_device_id ?? "",
    view?.settings.mic_device_label ?? "",
    view?.settings.mic_echo_cancellation !== false,
    view?.settings.mic_noise_suppression !== false,
    view?.settings.mic_auto_gain !== false,
    view?.settings.mic_sensitivity ?? 5,
  ].join("|");

  useEffect(() => {
    let cancelled = false;
    if (!canListenVad) {
      captureRef.current?.stopVad();
      return;
    }
    (async () => {
      try {
        const capture = await getCapture();
        if (cancelled) return;
        bargeInRef.current = false;
        capture.startVad({
          onStreamReset: () => {
            // Se cambió o reconectó el micrófono (p. ej. set desconectado): seguimos escuchando.
            bargeInRef.current = false;
            if (!manualWantedRef.current) {
              setActivity((p) =>
                p === "listening" ? (busyRef.current ? "thinking" : "idle") : p,
              );
            }
          },
          onSpeechStart: () => {
            const speakingNow = audioPlayingRef.current || activityRef.current === "speaking";
            const working = busyRef.current;
            if (speakingNow || working) {
              // XARMAN sigue hablando/trabajando mientras escucha: si la frase es para él,
              // se detendrá justo al confirmarlo; si es TV u otra persona, no se interrumpe.
              bargeInRef.current = true;
              window.setTimeout(() => {
                if (!audioPlayingRef.current && !busyRef.current) bargeInRef.current = false;
              }, 10_000);
              return;
            }
            setActivity((p) => (p === "idle" || p === "listening" ? "listening" : p));
          },
          onSegmentDropped: () => {
            bargeInRef.current = false;
            setActivity((p) =>
              p === "listening" ? (busyRef.current ? "thinking" : "idle") : p,
            );
          },
          onSegment: (wav) => {
            const wasBarge = bargeInRef.current;
            bargeInRef.current = false;
            if (!wasBarge) setActivity("thinking");
            void (async () => {
              try {
                const { text, speaker } = await analyzeWav(wav, speakerGateActive());
                if (speaker && speaker.available && speaker.matched === false) {
                  // La voz no es la del dueño registrado (TV, otra persona…): se ignora en silencio.
                  if (!wasBarge) {
                    setActivity((p) => (p === "thinking" ? "idle" : p));
                  }
                  return;
                }
                if (!text) {
                  if (wasBarge) return;
                  if (awaitingCommandRef.current) {
                    setActivity("idle");
                    return;
                  }
                  // Se detectó voz pero Whisper no entendió nada: avisamos al usuario.
                  speakNotUnderstood();
                  return;
                }
                if (wasBarge && isLikelyEcho(text, spokenTextRef.current)) {
                  // Era el eco de la propia voz de XARMAN: se ignora sin interrumpir.
                  return;
                }
                await processVadText(text, wasBarge ? { barge: true } : undefined);
              } catch (error) {
                if (wasBarge) return;
                showToast(errorMessage(error));
                setActivity((p) => (p === "thinking" ? "idle" : p));
              }
            })();
          },
        }, { sensitivity: viewRef.current?.settings.mic_sensitivity ?? 5 });
      } catch {
        if (cancelled) return;
        setHandsFree(false);
        showToast(
          "No se pudo abrir el micrófono para manos libres. Revisa el permiso de micrófono en Edge/Windows.",
        );
      }
    })();
    return () => {
      cancelled = true;
      captureRef.current?.stopVad();
    };
  }, [
    analyzeWav,
    canListenVad,
    getCapture,
    micSetupKey,
    processVadText,
    showToast,
    speakNotUnderstood,
    speakerGateActive,
  ]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages, tools, busy]);

  useEffect(
    () => () => {
      audioRef.current?.stop();
      if (followupTimerRef.current) window.clearTimeout(followupTimerRef.current);
      if (pendingTimerRef.current) window.clearTimeout(pendingTimerRef.current);
      if (awaitingTimerRef.current) window.clearTimeout(awaitingTimerRef.current);
      if (progressTimerRef.current) window.clearInterval(progressTimerRef.current);
      const capture = captureRef.current;
      captureRef.current = null;
      if (capture) void capture.close();
    },
    [],
  );

  async function handlePermission(decision: PermissionDecision) {
    const current = permission;
    if (!current) return;
    setPermission(null);
    try {
      await api.respondPermission(current.id, decision);
    } catch (error) {
      showToast(errorMessage(error));
    }
  }

  async function handleNewConversation() {
    if (busyRef.current) {
      showToast("Espera a que termine la tarea actual, señor.");
      return;
    }
    stopAudio();
    clearPendingConfirm();
    clearFollowupWindow();
    clearAwaitingCommand();
    try {
      await api.newConversation();
      setMessages([welcomeMessage()]);
      setTools([]);
      setActivity("idle");
      showToast("Nueva sesión iniciada.");
      inputRef.current?.focus();
    } catch (error) {
      showToast(errorMessage(error));
    }
  }

  function openSettings(tab: SettingsTab) {
    setSettingsTab(tab);
    setSettingsOpen(true);
  }

  const hasActiveKey = view ? view.secrets[view.settings.provider] : true;
  const wakeLabel = view?.settings.wake_word || "Xarman";
  const liveTool = [...tools].reverse().find((t) => t.status === "running");
  const liveAction = liveTool ? toolActionLabel(liveTool.tool) : null;
  const hudHint = pendingConfirm
    ? "¿Te refieres a mí, señor? Di «sí» o «no»."
    : awaitingCommand
      ? "Te escucho, señor… termina tu orden con calma."
      : activity === "acting" && liveAction
        ? `${liveAction}…`
        : activity === "listening" && handsFree && !recording
          ? "Te escucho…"
          : activity === "idle" && handsFree
          ? followupActive
            ? "Te sigo escuchando… puedes continuar la conversación sin repetir mi nombre."
            : `Di «${wakeLabel}» para darme una orden, señor.`
          : STATE_HINT[activity];

  return (
    <div className="app-shell">
      <div className="ambient-grid" aria-hidden="true" />

      <header className="topbar">
        <div className="brand">
          <div className="brand-mark">
            <span>X</span>
          </div>
          <div className="brand-text">
            <h1>XARMAN</h1>
            <p>ASISTENTE PERSONAL · v{view?.app_version ?? "0.1.0"}</p>
          </div>
        </div>

        <div className="topbar-center">
          <span className={`state-chip state-${activity}`}>
            <span className="state-dot" />
            {STATE_LABEL[activity]}
          </span>
          {view && (
            <span className="model-chip" title="Proveedor y modelo activos">
              <Sparkles size={13} />
              {providerLabel(view)} · {view.settings.model || "—"}
            </span>
          )}
        </div>

        <div className="topbar-actions">
          <span
            className={`conn-chip ${connected ? "on" : "off"}`}
            title={connected ? "Conectado al núcleo local" : "Sin conexión con el núcleo local"}
          >
            {connected ? <Wifi size={14} /> : <WifiOff size={14} />}
          </span>
          <button type="button" className="btn ghost small" onClick={() => openSettings("audit")}>
            <ShieldAlert size={15} /> Auditoría
          </button>
          <button type="button" className="btn ghost small" onClick={() => void handleNewConversation()}>
            <Plus size={15} /> Nueva sesión
          </button>
          <button type="button" className="btn secondary small" onClick={() => openSettings("settings")}>
            <Settings size={15} /> Ajustes
          </button>
        </div>
      </header>

      <main className="stage">
        <section className="hud-pane">
          <HudCanvas state={activity} />
          <div className="hud-overlay">
            <div className="hud-kicker">NÚCLEO X-01</div>
            <div className="hud-name">XARMAN</div>
            <div className={`hud-state-label state-${activity}`}>{STATE_LABEL[activity]}</div>
            <div className="hud-hint">{hudHint}</div>
          </div>
          <div className="hud-corners" aria-hidden="true">
            <span />
            <span />
            <span />
            <span />
          </div>
          {(recording || (activity === "listening" && handsFree)) && (
            <div className="listening-banner">
              <span className="pulse-dot" />{" "}
              {recording
                ? "Grabando… suelta el micrófono para enviar"
                : pendingConfirm
                  ? "Escuchando tu respuesta (sí / no)…"
                  : awaitingCommand
                    ? "Te escucho, señor… puedes continuar"
                    : "Manos libres: te escucho…"}
            </div>
          )}
        </section>

        <section className="console">
          <div className="console-head">
            <div className="console-title">
              <Wrench size={14} /> CONSOLA DE MANDO
            </div>
            <div className="console-meta">{loading ? "Cargando…" : "Sesión local · IPC autenticado"}</div>
          </div>

          <div className="messages">
            {messages.map((m) => (
              <div key={m.id} className={`msg ${m.role} ${m.error ? "error" : ""}`}>
                <div className="msg-avatar">
                  {m.role === "user" ? <User size={14} /> : <span>X</span>}
                </div>
                <div className="msg-bubble">
                  <div className="msg-head">
                    <span>{m.role === "user" ? "Tú" : "Xarman"}</span>
                    <span className="msg-time">
                      {new Date(m.ts).toLocaleTimeString("es-CO", {
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </span>
                  </div>
                  <MessageContent content={m.content} />
                  {m.meta && <div className="msg-meta">{m.meta}</div>}
                </div>
              </div>
            ))}
            {busy && tools.length === 0 && (
              <div className="thinking-row">
                <Loader2 size={15} className="spin" /> Xarman está pensando…
              </div>
            )}
            <div ref={endRef} />
          </div>

          {tools.length > 0 && (
            <div className="activity-strip">
              {tools.map((t) => (
                <div
                  key={t.id}
                  className={`tool-chip ${t.status}`}
                  title={t.summary ? `${t.tool} · ${t.summary}` : t.tool}
                >
                  {t.status === "running" ? (
                    <Loader2 size={13} className="spin" />
                  ) : t.status === "ok" ? (
                    <Check size={13} />
                  ) : t.status === "denied" ? (
                    <ShieldAlert size={13} />
                  ) : (
                    <X size={13} />
                  )}
                  <span className="tool-chip-name">{toolActionLabel(t.tool)}</span>
                  {t.argsSummary && t.argsSummary !== "{}" && (
                    <span className="tool-chip-args">{t.argsSummary}</span>
                  )}
                </div>
              ))}
            </div>
          )}

          {view && !hasActiveKey && (
            <div className="setup-banner">
              <KeyRound size={16} />
              <span>
                Configura tu API key de <strong>{providerLabel(view)}</strong> para empezar, señor.
              </span>
              <button
                type="button"
                className="btn small primary"
                onClick={() => openSettings("settings")}
              >
                Abrir ajustes
              </button>
            </div>
          )}

          <div className={`composer ${recording ? "is-recording" : ""}`}>
            <button
              type="button"
              className={`mic-btn ${recording ? "recording" : ""}`}
              disabled={busy}
              title="Mantén pulsado para hablar (Ctrl+Espacio)"
              aria-label="Mantener pulsado para hablar"
              onPointerDown={(e) => {
                e.preventDefault();
                try {
                  e.currentTarget.setPointerCapture(e.pointerId);
                } catch {
                  /* ignorar */
                }
                manualWantedRef.current = true;
                if (!busyRef.current) void startManualTalk();
              }}
              onPointerUp={(e) => {
                try {
                  e.currentTarget.releasePointerCapture(e.pointerId);
                } catch {
                  /* ignorar */
                }
                stopManualTalk();
              }}
              onPointerCancel={() => stopManualTalk()}
              onContextMenu={(e) => e.preventDefault()}
            >
              {recording ? <Square size={17} /> : <Mic size={18} />}
            </button>

            <textarea
              ref={inputRef}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  handleSend();
                }
              }}
              rows={1}
              placeholder={
                recording
                  ? "Escuchando tu voz…"
                  : handsFree
                    ? "Habla con XARMAN o escribe una orden…"
                    : "Escribe una orden o mantén pulsado el micrófono…"
              }
              disabled={busy}
              spellCheck={false}
            />

            <button
              type="button"
              className={`icon-toggle ${handsFree ? "on" : "off"}`}
              onClick={() => setHandsFree((v) => !v)}
              title={
                handsFree
                  ? "Manos libres activado: el micrófono escucha automáticamente (clic para desactivar)"
                  : "Manos libres desactivado: activa para que el micrófono escuche solo"
              }
              aria-label="Alternar manos libres"
            >
              <Radio size={18} />
            </button>

            <button
              type="button"
              className={`icon-toggle ${autoSpeak ? "on" : "off"}`}
              onClick={() => setAutoSpeak((v) => !v)}
              title={autoSpeak ? "Respuestas en voz alta activadas" : "Respuestas en voz alta desactivadas"}
              aria-label="Alternar voz de respuestas"
            >
              {autoSpeak ? <Volume2 size={18} /> : <VolumeX size={18} />}
            </button>

            <button
              type="button"
              className={`icon-toggle bass-toggle ${bass?.enabled ? "on" : "off"}`}
              onClick={() => void toggleBass()}
              disabled={!bass?.available}
              title={
                !bass?.available
                  ? "Modo bajo: instala Equalizer APO para activarlo"
                  : bass.enabled
                    ? "Modo bajo activado (clic para desactivar)"
                    : "Activar modo bajo (Bass Boost)"
              }
              aria-label="Alternar modo bajo"
              aria-pressed={bass?.enabled === true}
            >
              <Waves size={18} />
            </button>

            <button
              type="button"
              className="send-btn"
              onClick={() => handleSend()}
              disabled={busy || !input.trim()}
              aria-label="Enviar mensaje"
            >
              {busy ? <Loader2 size={18} className="spin" /> : <SendHorizontal size={18} />}
            </button>
          </div>
          <div className="composer-hint">
            Manos libres: di «{wakeLabel}» y tu orden · En conversación puedes continuar sin
            repetir el nombre · Mantén pulsado el micrófono o Ctrl+Espacio para una orden puntual ·
            Las acciones sensibles siempre piden tu confirmación
          </div>
        </section>
      </main>

      {settingsOpen && view && (
        <SettingsModal
          open={settingsOpen}
          initialTab={settingsTab}
          view={view}
          onClose={() => setSettingsOpen(false)}
          onRefresh={refreshView}
          onToast={showToast}
        />
      )}

      {permission && <PermissionModal request={permission} onRespond={handlePermission} />}

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
