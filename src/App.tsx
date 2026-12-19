import { useCallback, useEffect, useRef, useState } from "react";
import {
  Check,
  KeyRound,
  Loader2,
  Mic,
  Monitor,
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
import { VoiceCapture } from "./lib/voiceCapture";
import {
  classifyConfirmation,
  extractWakeCommand,
  isIncompleteCommand,
} from "./lib/addressing";
import type {
  ActivityState,
  ChatMessage,
  PermissionDecision,
  PermissionRequest,
  SettingsView,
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
  const sendRef = useRef<(text?: string) => void>(() => {});
  const liveChannelRef = useRef<BroadcastChannel | null>(null);

  useEffect(() => {
    viewRef.current = view;
  }, [view]);

  useEffect(() => {
    autoSpeakRef.current = autoSpeak;
    localStorage.setItem("xarman.autospeak", autoSpeak ? "1" : "0");
  }, [autoSpeak]);

  useEffect(() => {
    handsFreeRef.current = handsFree;
    localStorage.setItem("xarman.handsfree", handsFree ? "1" : "0");
  }, [handsFree]);

  // Sincroniza el estado en vivo con la ventanita mini siempre encima.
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
      try {
        localStorage.setItem("xarman.liveState", JSON.stringify(payload));
      } catch {
        /* ignorar */
      }
      try {
        if (!liveChannelRef.current && typeof BroadcastChannel !== "undefined") {
          liveChannelRef.current = new BroadcastChannel("xarman-live");
        }
        liveChannelRef.current?.postMessage(payload);
      } catch {
        /* ignorar */
      }
    };
    publish();
    const timer = window.setInterval(publish, 2000);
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

  useEffect(
    () => () => {
      try {
        liveChannelRef.current?.close();
      } catch {
        /* ignorar */
      }
    },
    [],
  );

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

  const stopAudio = useCallback(() => {
    audioRef.current?.stop();
    audioRef.current = null;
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
      onAgentEvent: (event) => {
        if (event.kind === "status" && event.status === "thinking") {
          setActivity("thinking");
        } else if (event.kind === "tool_call" && event.id) {
          const id = event.id;
          setActivity("acting");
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
        }
      },
    });
    return disconnect;
  }, []);

  const speakReply = useCallback(
    async (text: string) => {
      const current = viewRef.current;
      const clean = cleanForSpeech(text);
      if (!clean || !current?.settings.voice_enabled) {
        setActivity("idle");
        return;
      }
      stopAudio();
      setActivity("speaking");

      const finish = () => {
        audioRef.current = null;
        setActivity((prev) => (prev === "speaking" ? "idle" : prev));
      };

      // El backend usa OpenAI si hay clave o la voz local de Windows (SAPI) si no.
      // Si el backend falla, se intenta la voz del navegador como último recurso.
      try {
        const speech = await api.synthesizeSpeech(clean);
        audioRef.current = playAudioBase64(speech.audio_base64, speech.mime, finish);
        return;
      } catch (error) {
        if (localTtsAvailable()) {
          audioRef.current = speakLocal(clean, current.settings.voice_name, finish);
          return;
        }
        showToast(errorMessage(error));
        finish();
      }
    },
    [showToast, stopAudio],
  );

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
   * Tras decir «Xarman» (o una frase a medias como «necesito que…») espera en
   * silencio hasta que el usuario termine su orden, sin interrumpirle hablando.
   */
  const beginAwaitingCommand = useCallback(
    (fragment: string) => {
      awaitingCommandRef.current = true;
      awaitingFragmentRef.current = fragment.trim();
      setAwaitingCommand(true);
      if (awaitingTimerRef.current) window.clearTimeout(awaitingTimerRef.current);
      const rawSeconds = viewRef.current?.settings.wake_wait_seconds ?? 8;
      const waitMs = Math.min(30, Math.max(2, Math.round(rawSeconds))) * 1000;
      awaitingTimerRef.current = window.setTimeout(() => {
        awaitingTimerRef.current = null;
        if (!awaitingCommandRef.current) return;
        awaitingCommandRef.current = false;
        awaitingFragmentRef.current = "";
        setAwaitingCommand(false);
        setActivity("idle");
        openFollowupWindow(true);
        void speakReply("¿Sí, señor?");
      }, waitMs);
      setActivity("listening");
    },
    [openFollowupWindow, speakReply],
  );

  const executeCommand = useCallback(
    (command: string) => {
      const clean = command.trim();
      if (!clean) return;
      clearPendingConfirm();
      clearAwaitingCommand();
      setInput("");
      sendRef.current(clean);
    },
    [clearAwaitingCommand, clearPendingConfirm],
  );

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
    async (text: string) => {
      if (!text || busyRef.current) return;
      busyRef.current = true;
      setBusy(true);
      setTools([]);
      clearPendingConfirm();
      clearAwaitingCommand();
      stopAudio();
      setMessages((prev) => [...prev, { id: uid(), role: "user", content: text, ts: Date.now() }]);
      setActivity("thinking");
      try {
        const reply = await api.chatSend(text);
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
        const shouldSpeak =
          autoSpeakRef.current && Boolean(viewRef.current?.settings.voice_enabled);
        if (shouldSpeak) {
          await speakReply(reply.reply);
        } else {
          setActivity("idle");
        }
      } catch (error) {
        const msg = errorMessage(error);
        setMessages((prev) => [
          ...prev,
          { id: uid(), role: "assistant", content: msg, ts: Date.now(), error: true },
        ]);
        setActivity("error");
        window.setTimeout(() => setActivity((prev) => (prev === "error" ? "idle" : prev)), 4500);
      } finally {
        busyRef.current = false;
        setBusy(false);
      }
    },
    [clearAwaitingCommand, clearPendingConfirm, openFollowupWindow, speakReply, stopAudio],
  );

  function handleSend(override?: string) {
    const text = (override ?? input).trim();
    if (!text || busyRef.current) return;
    // Si hay una pregunta de confirmación pendiente, un "sí"/"no" escrito también la responde.
    if (pendingConfirmRef.current && classifyConfirmation(text) !== "unknown") {
      setInput("");
      void processVadText(text);
      return;
    }
    setInput("");
    void runSend(text);
  }
  sendRef.current = handleSend;

  // -------------------------------------------------------------------------
  // Voz: push-to-talk (botón o Ctrl+Espacio) + manos libres con VAD
  // -------------------------------------------------------------------------
  const getCapture = useCallback(async (): Promise<VoiceCapture> => {
    if (!captureRef.current) captureRef.current = new VoiceCapture();
    await captureRef.current.ensureStarted();
    return captureRef.current;
  }, []);

  const transcribeWav = useCallback(async (wav: Blob): Promise<string> => {
    const base64 = await blobToBase64(wav);
    const { text } = await api.transcribeAudio(base64, "audio/wav");
    return text.trim();
  }, []);

  /**
   * Decide qué hacer con una frase escuchada en manos libres:
   *  - Confirmación pendiente ("¿Te refieres a mí?") → sí / no.
   *  - Modo libre → se envía todo.
   *  - Palabra de activación ("Xarman…") → se ejecuta directo.
   *  - Ventana de seguimiento → clasificador semántico sin herramientas: SI / NO / DUDA.
   *  - Fuera de ventana → se descarta localmente (no se envía a ningún modelo).
   */
  const processVadText = useCallback(
    async (rawText: string) => {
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

      // 1.5) Esperando que el usuario termine la orden tras "Xarman" o tras una frase incompleta.
      // Mientras espera NO habla ni interrumpe: solo sigue escuchando en silencio.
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
        const combined = `${awaitingFragmentRef.current} ${text}`.trim();
        if (isIncompleteCommand(combined)) {
          // Aún sigue incompleta: seguimos esperando sin responder.
          beginAwaitingCommand(combined);
          return;
        }
        executeCommand(combined);
        return;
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
      clearPendingConfirm,
      executeCommand,
      openFollowupWindow,
      showToast,
      speakReply,
    ],
  );

  const startManualTalk = useCallback(async () => {
    if (busyRef.current) return;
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

  // Manos libres: VAD activo solo cuando XARMAN está en espera (no mientras piensa/habla).
  const canListenVad =
    handsFree &&
    !loading &&
    !busy &&
    !recording &&
    !settingsOpen &&
    !permission &&
    activity !== "thinking" &&
    activity !== "acting" &&
    activity !== "speaking" &&
    activity !== "error";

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
        capture.startVad({
          onSpeechStart: () =>
            setActivity((p) => (p === "idle" || p === "listening" ? "listening" : p)),
          onSegment: (wav) => {
            setActivity("thinking");
            void (async () => {
              try {
                const text = await transcribeWav(wav);
                if (!text) {
                  // Se detectó voz pero Whisper no entendió nada: avisamos al usuario.
                  speakNotUnderstood();
                  return;
                }
                await processVadText(text);
              } catch (error) {
                showToast(errorMessage(error));
                setActivity((p) => (p === "thinking" ? "idle" : p));
              }
            })();
          },
        });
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
  }, [canListenVad, getCapture, processVadText, showToast, speakNotUnderstood, transcribeWav]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages, tools, busy]);

  useEffect(
    () => () => {
      audioRef.current?.stop();
      if (followupTimerRef.current) window.clearTimeout(followupTimerRef.current);
      if (pendingTimerRef.current) window.clearTimeout(pendingTimerRef.current);
      if (awaitingTimerRef.current) window.clearTimeout(awaitingTimerRef.current);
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
          <button
            type="button"
            className="btn ghost small"
            title="Abrir o traer al frente la ventanita mini siempre visible"
            onClick={() =>
              void api.openMiniHud().catch((error) => showToast(errorMessage(error)))
            }
          >
            <Monitor size={15} /> Mini HUD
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
