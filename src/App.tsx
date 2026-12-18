import { useCallback, useEffect, useRef, useState } from "react";
import {
  Check,
  KeyRound,
  Loader2,
  Mic,
  Plus,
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
  getLocalRecognitionCtor,
  localTtsAvailable,
  playAudioBase64,
  speakLocal,
  type LocalRecognition,
  type PlaybackHandle,
} from "./lib/audio";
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
  const [recording, setRecording] = useState(false);
  const [connected, setConnected] = useState(true);
  const [loading, setLoading] = useState(true);

  const viewRef = useRef<SettingsView | null>(null);
  const busyRef = useRef(false);
  const autoSpeakRef = useRef(autoSpeak);
  const audioRef = useRef<PlaybackHandle | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const recognitionRef = useRef<LocalRecognition | null>(null);
  const localFinalRef = useRef("");
  const wantRecordingRef = useRef(false);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const toastTimer = useRef<number | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const sendRef = useRef<(text?: string) => void>(() => {});

  useEffect(() => {
    viewRef.current = view;
  }, [view]);

  useEffect(() => {
    autoSpeakRef.current = autoSpeak;
    localStorage.setItem("xarman.autospeak", autoSpeak ? "1" : "0");
  }, [autoSpeak]);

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

      // Si hay clave de OpenAI se usa su voz (más natural). Si no, o si falla, voz local.
      if (current.secrets.openai) {
        try {
          const speech = await api.synthesizeSpeech(clean);
          audioRef.current = playAudioBase64(speech.audio_base64, speech.mime, finish);
          return;
        } catch (error) {
          if (!localTtsAvailable()) {
            showToast(errorMessage(error));
            finish();
            return;
          }
        }
      }

      if (localTtsAvailable()) {
        audioRef.current = speakLocal(clean, current.settings.voice_name, finish);
      } else {
        showToast("No hay voz disponible. Instala voces en Windows o agrega una clave de OpenAI.");
        finish();
      }
    },
    [showToast, stopAudio],
  );

  const runSend = useCallback(
    async (text: string) => {
      if (!text || busyRef.current) return;
      busyRef.current = true;
      setBusy(true);
      setTools([]);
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
    [speakReply, stopAudio],
  );

  function handleSend(override?: string) {
    const text = (override ?? input).trim();
    if (!text || busyRef.current) return;
    setInput("");
    void runSend(text);
  }
  sendRef.current = handleSend;

  // -------------------------------------------------------------------------
  // Dictado por voz (push-to-talk con el botón o Ctrl+Espacio)
  // -------------------------------------------------------------------------
  const stopRecording = useCallback(() => {
    wantRecordingRef.current = false;
    const recognition = recognitionRef.current;
    if (recognition) {
      recognitionRef.current = null;
      try {
        recognition.stop();
      } catch {
        /* ignorar */
      }
    }
    const recorder = recorderRef.current;
    recorderRef.current = null;
    if (recorder && recorder.state !== "inactive") {
      try {
        recorder.stop();
      } catch {
        /* ignorar */
      }
    }
  }, []);

  /** Dictado local con la Web Speech API de Edge (no requiere clave de OpenAI). */
  const startLocalRecognition = useCallback(() => {
    const Ctor = getLocalRecognitionCtor();
    if (!Ctor) {
      showToast(
        "El dictado local no está disponible en este navegador. Escribe la orden o agrega una clave de OpenAI para voz.",
      );
      return false;
    }
    if (recognitionRef.current) return true;
    wantRecordingRef.current = true;
    stopAudio();
    localFinalRef.current = "";

    let recognition: LocalRecognition;
    try {
      recognition = new Ctor();
    } catch {
      showToast("No se pudo iniciar el reconocimiento de voz local.");
      return false;
    }

    const browserLang = navigator.language || "es-CO";
    recognition.lang = browserLang.toLowerCase().startsWith("es") ? browserLang : "es-CO";
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.onresult = (event) => {
      let finalText = "";
      let interimText = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        const transcript = result[0]?.transcript ?? "";
        if (result.isFinal) finalText += transcript;
        else interimText += transcript;
      }
      if (finalText.trim()) {
        localFinalRef.current =
          (localFinalRef.current ? `${localFinalRef.current} ` : "") + finalText.trim();
        setInput(localFinalRef.current);
      } else if (interimText.trim()) {
        setInput(interimText.trim());
      }
    };
    recognition.onerror = (event) => {
      const code = event?.error ?? "";
      if (!code || code === "aborted" || code === "no-speech") return;
      const message =
        code === "not-allowed" || code === "service-not-allowed"
          ? "Permiso de micrófono denegado para el dictado local."
          : code === "network"
            ? "El dictado local de Edge necesita conexión a internet."
            : `Error de dictado local: ${code}`;
      showToast(message);
    };
    recognition.onend = () => {
      if (recognitionRef.current === recognition) recognitionRef.current = null;
      wantRecordingRef.current = false;
      setRecording(false);
      const text = localFinalRef.current.trim();
      localFinalRef.current = "";
      if (!text) {
        setActivity((p) => (p === "listening" ? "idle" : p));
        return;
      }
      setInput("");
      setActivity("thinking");
      if (!busyRef.current) sendRef.current(text);
      else setActivity("idle");
    };

    try {
      recognition.start();
    } catch {
      showToast("No se pudo iniciar el micrófono para el dictado local.");
      return false;
    }
    recognitionRef.current = recognition;
    setRecording(true);
    setActivity("listening");
    return true;
  }, [showToast, stopAudio]);

  const startRecording = useCallback(async () => {
    if (recorderRef.current || recognitionRef.current || busyRef.current) return;
    // Sin clave de OpenAI: dictado local de Edge (Web Speech API).
    if (!viewRef.current?.secrets.openai) {
      startLocalRecognition();
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      showToast("Este entorno no permite grabar audio.");
      return;
    }
    wantRecordingRef.current = true;
    stopAudio();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!wantRecordingRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      streamRef.current = stream;
      const candidates = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus"];
      const mimeType = candidates.find((m) => MediaRecorder.isTypeSupported(m));
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      chunksRef.current = [];
      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunksRef.current.push(ev.data);
      };
      recorder.onstop = () => {
        const mime = recorder.mimeType || mimeType || "audio/webm";
        const blob = new Blob(chunksRef.current, { type: mime });
        chunksRef.current = [];
        stream.getTracks().forEach((t) => t.stop());
        if (streamRef.current === stream) streamRef.current = null;
        recorderRef.current = null;
        setRecording(false);
        if (blob.size < 1500) {
          setActivity((p) => (p === "listening" ? "idle" : p));
          return;
        }
        setActivity("thinking");
        void (async () => {
          try {
            const base64 = await blobToBase64(blob);
            const { text } = await api.transcribeAudio(base64, mime);
            const clean = text.trim();
            if (clean) sendRef.current(clean);
            else setActivity("idle");
          } catch (error) {
            showToast(errorMessage(error));
            setActivity("idle");
          }
        })();
      };
      recorder.start();
      recorderRef.current = recorder;
      setRecording(true);
      setActivity("listening");
    } catch {
      wantRecordingRef.current = false;
      showToast("No se pudo acceder al micrófono. Revisa los permisos de micrófono en Windows/Edge.");
      setActivity((p) => (p === "listening" ? "idle" : p));
    }
  }, [showToast, startLocalRecognition, stopAudio]);

  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (ev.ctrlKey && ev.code === "Space" && !settingsOpen && !permission) {
        ev.preventDefault();
        if (recorderRef.current || recognitionRef.current) stopRecording();
        else void startRecording();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [permission, settingsOpen, startRecording, stopRecording]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages, tools, busy]);

  useEffect(
    () => () => {
      audioRef.current?.stop();
      streamRef.current?.getTracks().forEach((t) => t.stop());
      try {
        recognitionRef.current?.abort();
      } catch {
        /* ignorar */
      }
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
            <div className="hud-hint">{STATE_HINT[activity]}</div>
          </div>
          <div className="hud-corners" aria-hidden="true">
            <span />
            <span />
            <span />
            <span />
          </div>
          {recording && (
            <div className="listening-banner">
              <span className="pulse-dot" /> Grabando… suelta el micrófono para enviar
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
                  title={t.summary || t.argsSummary || t.tool}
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
                  <span className="tool-chip-name">{t.tool}</span>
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
                if (!busyRef.current) void startRecording();
              }}
              onPointerUp={(e) => {
                try {
                  e.currentTarget.releasePointerCapture(e.pointerId);
                } catch {
                  /* ignorar */
                }
                stopRecording();
              }}
              onPointerCancel={() => stopRecording()}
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
                  : "Escribe una orden o mantén pulsado el micrófono…"
              }
              disabled={busy}
              spellCheck={false}
            />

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
            Enter para enviar · Shift+Enter nueva línea · Ctrl+Espacio para dictar · Las acciones
            sensibles siempre piden tu confirmación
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
