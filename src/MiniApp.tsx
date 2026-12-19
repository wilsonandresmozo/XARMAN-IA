import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
} from "react";
import HudCanvas from "./components/HudCanvas";
import { api } from "./lib/api";
import type { ActivityState } from "./lib/types";

interface LiveState {
  activity: ActivityState;
  awaitingCommand: boolean;
  pendingConfirm: boolean;
  followupActive: boolean;
  handsFree: boolean;
  recording: boolean;
  wakeWord: string;
}

const DEFAULT_LIVE: LiveState = {
  activity: "idle",
  awaitingCommand: false,
  pendingConfirm: false,
  followupActive: false,
  handsFree: true,
  recording: false,
  wakeWord: "Xarman",
};

const LABELS: Record<ActivityState, string> = {
  idle: "EN ESPERA",
  listening: "ESCUCHANDO",
  thinking: "PROCESANDO",
  acting: "EJECUTANDO",
  speaking: "HABLANDO",
  error: "ERROR",
};

/** Color de acento (RGB) de la esfera según el estado, para el aro 3D y los textos. */
const ACCENTS: Record<ActivityState, string> = {
  idle: "0, 212, 255",
  listening: "45, 255, 176",
  thinking: "138, 120, 255",
  acting: "255, 154, 46",
  speaking: "0, 212, 255",
  error: "255, 68, 102",
};

const PAUSED_ACCENT = "140, 168, 196";

function readInitial(): LiveState {
  try {
    const raw = localStorage.getItem("xarman.liveState");
    if (!raw) return DEFAULT_LIVE;
    const parsed = JSON.parse(raw) as Partial<LiveState>;
    return { ...DEFAULT_LIVE, ...parsed };
  } catch {
    return DEFAULT_LIVE;
  }
}

/**
 * Orbe mini siempre encima (ventana circular sin marco): refleja el estado en
 * vivo de la ventana principal y mantiene su propia conexión SSE para que el
 * servidor siga vivo y puedas hacer clic en él para reabrir la principal.
 */
export default function MiniApp() {
  const [live, setLive] = useState<LiveState>(readInitial);
  const [serverOk, setServerOk] = useState(true);
  const [mainConnected, setMainConnected] = useState(true);
  const liveRef = useRef(live);
  liveRef.current = live;

  // Estado en vivo desde la ventana principal (BroadcastChannel + storage).
  useEffect(() => {
    const apply = (data: Partial<LiveState> | null | undefined) => {
      if (!data || typeof data !== "object") return;
      setLive((prev) => ({ ...prev, ...data }));
    };

    const channel =
      typeof BroadcastChannel !== "undefined" ? new BroadcastChannel("xarman-live") : null;
    if (channel) {
      channel.onmessage = (event) => apply(event.data as Partial<LiveState>);
    }
    const onStorage = (event: StorageEvent) => {
      if (event.key !== "xarman.liveState" || !event.newValue) return;
      try {
        apply(JSON.parse(event.newValue) as Partial<LiveState>);
      } catch {
        /* ignorar */
      }
    };
    window.addEventListener("storage", onStorage);

    return () => {
      channel?.close();
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  // SSE propio (rol mini): mantiene el servidor local vivo aunque se cierre la
  // ventana principal y permite reabrirla con un clic.
  useEffect(() => {
    const token = window.__XARMAN_TOKEN__ ?? "";
    const source = new EventSource(
      `/api/events?token=${encodeURIComponent(token)}&client=mini`,
    );
    source.onopen = () => setServerOk(true);
    source.onerror = () => setServerOk(false);
    return () => source.close();
  }, []);

  // Saber si la ventana principal está conectada.
  useEffect(() => {
    let cancelled = false;
    const check = async () => {
      try {
        const status = await api.getLiveStatus();
        if (cancelled) return;
        setServerOk(true);
        setMainConnected(status.mainConnected);
      } catch {
        if (!cancelled) {
          setServerOk(false);
          setMainConnected(false);
        }
      }
    };
    void check();
    const timer = window.setInterval(() => void check(), 2500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, []);

  const activity = live.activity;
  const paused = !serverOk || !mainConnected;
  const stateLabel = !serverOk
    ? "SIN CONEXIÓN"
    : !mainConnected
      ? "EN PAUSA"
      : live.pendingConfirm
        ? "¿SÍ O NO?"
        : live.awaitingCommand
          ? "ESCUCHANDO"
          : (LABELS[activity] ?? "EN ESPERA");

  const hint = !serverOk
    ? "Cierra y abre XARMAN"
    : !mainConnected
      ? "Clic para abrir XARMAN"
      : live.pendingConfirm
        ? "Di «sí» o «no», señor"
        : live.awaitingCommand
          ? "Te escucho, señor…"
          : activity === "idle"
            ? live.handsFree
              ? `Di «${live.wakeWord}»`
              : "Micrófono en pausa"
            : activity === "listening"
              ? "Te escucho…"
              : activity === "thinking"
                ? "Procesando…"
                : activity === "acting"
                  ? "Ejecutando…"
                  : activity === "speaking"
                    ? "Hablando…"
                    : "Revisa la consola";

  const micOn = live.handsFree && !paused && mainConnected && activity !== "speaking";

  const accentKey: ActivityState | "paused" = paused
    ? "paused"
    : live.pendingConfirm || live.awaitingCommand
      ? "listening"
      : activity;
  const accent = accentKey === "paused" ? PAUSED_ACCENT : (ACCENTS[accentKey] ?? ACCENTS.idle);
  const orbState = paused ? "idle" : activity;

  function handleOpenMain() {
    void api.showMainWindow().catch(() => {
      try {
        window.location.reload();
      } catch {
        /* ignorar */
      }
    });
  }

  function handleCloseMini(event: MouseEvent) {
    event.stopPropagation();
    void api.closeMiniHud().catch(() => {
      /* la ventana ya se cerró o el servidor no responde */
    });
  }

  return (
    <div
      className={`mini-shell${paused ? " paused" : ""}`}
      onClick={handleOpenMain}
      title="Abrir la ventana principal de XARMAN"
      style={{ "--acc": accent } as CSSProperties}
    >
      <HudCanvas state={orbState} showReadout={false} />
      <div className="mini-sphere" />
      <div className="mini-bezel" />
      <div className="mini-overlay">
        <div className="mini-name">XARMAN</div>
        <div className={`mini-state state-${orbState}`}>{stateLabel}</div>
        <div className="mini-hint">{hint}</div>
        <div className={`mini-mic ${micOn ? "on" : "off"}`}>
          <span className="mini-mic-dot" /> {micOn ? "MIC ACTIVO" : "MIC EN PAUSA"}
        </div>
      </div>
      <button
        type="button"
        className="mini-close"
        aria-label="Cerrar el orbe mini de XARMAN"
        title="Cerrar mini HUD"
        onClick={handleCloseMini}
      >
        ×
      </button>
    </div>
  );
}
