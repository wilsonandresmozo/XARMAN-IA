import { useEffect, useRef } from "react";
import type { ActivityState } from "../lib/types";

type RGB = [number, number, number];

const THEMES: Record<ActivityState, { primary: RGB; accent: RGB }> = {
  idle: { primary: [0, 212, 255], accent: [255, 154, 46] },
  listening: { primary: [45, 255, 176], accent: [0, 212, 255] },
  thinking: { primary: [138, 120, 255], accent: [0, 212, 255] },
  acting: { primary: [255, 154, 46], accent: [255, 220, 120] },
  speaking: { primary: [0, 212, 255], accent: [126, 234, 255] },
  error: { primary: [255, 68, 102], accent: [255, 160, 120] },
};

function rgba(c: RGB, a: number): string {
  return `rgba(${c[0]}, ${c[1]}, ${c[2]}, ${a})`;
}

interface Star {
  x: number;
  y: number;
  r: number;
  speed: number;
  phase: number;
}

interface Props {
  state: ActivityState;
  /** Muestra las lecturas técnicas de la esquina inferior (se oculta en la mini HUD). */
  showReadout?: boolean;
}

export default function HudCanvas({ state, showReadout = true }: Props) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stateRef = useRef<ActivityState>(state);

  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let width = 0;
    let height = 0;
    let raf = 0;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    const stars: Star[] = Array.from({ length: 150 }, () => ({
      x: Math.random(),
      y: Math.random(),
      r: Math.random() * 1.5 + 0.3,
      speed: Math.random() * 0.02 + 0.004,
      phase: Math.random() * Math.PI * 2,
    }));

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      width = Math.max(1, rect.width);
      height = Math.max(1, rect.height);
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    resize();

    let current: ActivityState = stateRef.current;
    let blend = 0;

    const draw = (now: number) => {
      const t = now / 1000;
      const target = stateRef.current;
      if (target !== current) {
        // transición suave de color
        blend = Math.min(1, blend + 0.04);
        if (blend >= 1) {
          current = target;
          blend = 0;
        }
      }
      const from = THEMES[current];
      const to = THEMES[target];
      const mix = (a: RGB, b: RGB, k: number): RGB => [
        a[0] + (b[0] - a[0]) * k,
        a[1] + (b[1] - a[1]) * k,
        a[2] + (b[2] - a[2]) * k,
      ];
      const k = target === current ? 0 : blend;
      const primary = mix(from.primary, to.primary, k);
      const accent = mix(from.accent, to.accent, k);
      const activeState = target === current ? current : target;

      // Fondo
      const bg = ctx.createRadialGradient(
        width / 2,
        height * 0.5,
        0,
        width / 2,
        height * 0.5,
        Math.max(width, height) * 0.75,
      );
      bg.addColorStop(0, "rgba(6, 20, 44, 0.92)");
      bg.addColorStop(0.5, "rgba(2, 8, 20, 0.96)");
      bg.addColorStop(1, "rgba(1, 3, 9, 1)");
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, width, height);

      // Nebulosas de color
      const neb1 = ctx.createRadialGradient(
        width * 0.25,
        height * 0.22,
        0,
        width * 0.25,
        height * 0.22,
        width * 0.45,
      );
      neb1.addColorStop(0, rgba(primary, 0.08));
      neb1.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = neb1;
      ctx.fillRect(0, 0, width, height);

      const neb2 = ctx.createRadialGradient(
        width * 0.82,
        height * 0.85,
        0,
        width * 0.82,
        height * 0.85,
        width * 0.4,
      );
      neb2.addColorStop(0, rgba(accent, 0.06));
      neb2.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = neb2;
      ctx.fillRect(0, 0, width, height);

      // Estrellas
      for (const s of stars) {
        const twinkle = 0.35 + 0.65 * Math.abs(Math.sin(t * 0.9 + s.phase));
        const y = (s.y + t * s.speed) % 1;
        ctx.fillStyle = `rgba(160, 220, 255, ${0.22 * twinkle})`;
        ctx.beginPath();
        ctx.arc(s.x * width, y * height, s.r, 0, Math.PI * 2);
        ctx.fill();
      }

      const cx = width / 2;
      const cy = height * 0.5;
      const s = Math.min(width, height) / 640;

      // Anillos externos
      ctx.save();
      ctx.translate(cx, cy);

      // Anillo punteado exterior giratorio
      ctx.save();
      ctx.rotate(t * 0.05);
      ctx.strokeStyle = rgba(primary, 0.22);
      ctx.lineWidth = 1.2 * s;
      ctx.setLineDash([3 * s, 9 * s]);
      ctx.beginPath();
      ctx.arc(0, 0, 252 * s, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();

      // Marcas de graduación
      ctx.save();
      ctx.rotate(-t * 0.03);
      for (let i = 0; i < 72; i++) {
        const a = (i / 72) * Math.PI * 2;
        const long = i % 6 === 0;
        const r1 = (long ? 264 : 268) * s;
        const r2 = 276 * s;
        ctx.strokeStyle = rgba(primary, long ? 0.5 : 0.2);
        ctx.lineWidth = (long ? 1.6 : 1) * s;
        ctx.beginPath();
        ctx.moveTo(Math.cos(a) * r1, Math.sin(a) * r1);
        ctx.lineTo(Math.cos(a) * r2, Math.sin(a) * r2);
        ctx.stroke();
      }
      ctx.restore();

      // Arcos segmentados
      ctx.save();
      ctx.rotate(t * 0.14);
      ctx.lineWidth = 3 * s;
      ctx.lineCap = "round";
      for (let i = 0; i < 4; i++) {
        const start = (i / 4) * Math.PI * 2;
        const len = activeState === "thinking" ? 0.7 : 0.42;
        ctx.strokeStyle = rgba(primary, 0.55);
        ctx.shadowColor = rgba(primary, 0.8);
        ctx.shadowBlur = 12 * s;
        ctx.beginPath();
        ctx.arc(0, 0, 212 * s, start, start + len);
        ctx.stroke();
      }
      ctx.restore();

      // Anillo medio con nodos orbitando
      ctx.save();
      ctx.rotate(-t * 0.22);
      ctx.strokeStyle = rgba(accent, 0.35);
      ctx.lineWidth = 1.4 * s;
      ctx.beginPath();
      ctx.arc(0, 0, 168 * s, 0, Math.PI * 2);
      ctx.stroke();
      for (let i = 0; i < 3; i++) {
        const a = (i / 3) * Math.PI * 2;
        const nx = Math.cos(a) * 168 * s;
        const ny = Math.sin(a) * 168 * s;
        ctx.fillStyle = rgba(accent, 0.95);
        ctx.shadowColor = rgba(accent, 1);
        ctx.shadowBlur = 16 * s;
        ctx.beginPath();
        ctx.arc(nx, ny, 4.5 * s, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();

      // Corona de barras (voz / escucha)
      const energy =
        activeState === "speaking"
          ? 1
          : activeState === "listening"
            ? 0.55
            : activeState === "acting"
              ? 0.45
              : activeState === "thinking"
                ? 0.3
                : activeState === "error"
                  ? 0.25
                  : 0.14;
      const bars = 56;
      ctx.save();
      ctx.rotate(t * 0.18);
      for (let i = 0; i < bars; i++) {
        const a = (i / bars) * Math.PI * 2;
        const wave =
          Math.sin(i * 0.55 + t * (3 + energy * 4)) * 0.5 +
          Math.sin(i * 1.3 - t * 2.1) * 0.3 +
          Math.sin(t * 1.4 + i) * 0.2;
        const amp =
          activeState === "idle" || activeState === "error"
            ? (wave * 0.5 + 0.5) * 6 * s * energy * 2
            : (wave * 0.5 + 0.5) * (10 + 34 * energy) * s;
        const r1 = 128 * s;
        const r2 = r1 + Math.max(2 * s, amp);
        ctx.strokeStyle = rgba(primary, activeState === "idle" ? 0.3 : 0.75);
        ctx.lineWidth = 2.4 * s;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(Math.cos(a) * r1, Math.sin(a) * r1);
        ctx.lineTo(Math.cos(a) * r2, Math.sin(a) * r2);
        ctx.stroke();
      }
      ctx.restore();

      // Núcleo
      const pulseSpeed =
        activeState === "thinking"
          ? 4.2
          : activeState === "speaking"
            ? 5.5
            : activeState === "listening"
              ? 3.2
              : activeState === "acting"
                ? 4.8
                : 1.6;
      const pulseAmp = activeState === "idle" ? 3.5 : 7.5;
      const coreR = (66 + Math.sin(t * pulseSpeed) * pulseAmp) * s;

      const glow = ctx.createRadialGradient(0, 0, coreR * 0.2, 0, 0, coreR * 2.4);
      glow.addColorStop(0, rgba(primary, 0.42));
      glow.addColorStop(0.45, rgba(primary, 0.14));
      glow.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(0, 0, coreR * 2.4, 0, Math.PI * 2);
      ctx.fill();

      const core = ctx.createRadialGradient(
        -coreR * 0.25,
        -coreR * 0.3,
        coreR * 0.1,
        0,
        0,
        coreR,
      );
      core.addColorStop(0, "rgba(235, 252, 255, 0.98)");
      core.addColorStop(0.3, rgba(primary, 0.95));
      core.addColorStop(0.75, rgba(primary, 0.35));
      core.addColorStop(1, "rgba(2, 10, 24, 0.9)");
      ctx.fillStyle = core;
      ctx.shadowColor = rgba(primary, 0.9);
      ctx.shadowBlur = 34 * s;
      ctx.beginPath();
      ctx.arc(0, 0, coreR, 0, Math.PI * 2);
      ctx.fill();
      ctx.shadowBlur = 0;

      // Anillo interior del núcleo + punto de acento
      ctx.strokeStyle = "rgba(255,255,255,0.55)";
      ctx.lineWidth = 1.4 * s;
      ctx.beginPath();
      ctx.arc(0, 0, coreR * 0.62, 0, Math.PI * 2);
      ctx.stroke();

      if (activeState === "thinking") {
        ctx.save();
        ctx.rotate(t * 2.4);
        ctx.strokeStyle = rgba(accent, 0.95);
        ctx.lineWidth = 3 * s;
        ctx.setLineDash([10 * s, 14 * s]);
        ctx.beginPath();
        ctx.arc(0, 0, coreR * 0.86, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }

      if (activeState === "acting") {
        ctx.save();
        ctx.rotate(-t * 1.6);
        ctx.strokeStyle = rgba(accent, 0.9);
        ctx.lineWidth = 2.6 * s;
        for (let i = 0; i < 3; i++) {
          const a = (i / 3) * Math.PI * 2;
          ctx.beginPath();
          ctx.arc(0, 0, 100 * s, a, a + 0.55);
          ctx.stroke();
        }
        ctx.restore();
      }

      ctx.fillStyle = rgba(accent, 0.95);
      ctx.shadowColor = rgba(accent, 1);
      ctx.shadowBlur = 14 * s;
      ctx.beginPath();
      ctx.arc(0, 0, 4.2 * s, 0, Math.PI * 2);
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.restore();

      // Lecturas técnicas decorativas
      if (showReadout) {
        ctx.save();
        ctx.font = `${Math.max(9, 10 * s)}px Consolas, "Courier New", monospace`;
        ctx.fillStyle = rgba(primary, 0.4);
        ctx.textAlign = "left";
        const statusLine =
          activeState === "thinking"
            ? "PROCESANDO..."
            : activeState === "acting"
              ? "EJECUTANDO HERRAMIENTA..."
              : activeState === "speaking"
                ? "SINTETIZANDO VOZ..."
                : activeState === "listening"
                  ? "ESCUCHANDO..."
                  : activeState === "error"
                    ? "ERROR DE SEÑAL"
                    : "EN ESPERA";
        ctx.fillText(`XARMAN CORE // ${statusLine}`, 22, height - 22);
        ctx.textAlign = "right";
        ctx.fillText(
          `T+${t.toFixed(1).padStart(7, "0")}s  //  SECURE-IPC`,
          width - 22,
          height - 22,
        );
        ctx.restore();
      }

      raf = requestAnimationFrame(draw);
    };

    raf = requestAnimationFrame(draw);

    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
    };
  }, []);

  return <canvas ref={canvasRef} className="hud-canvas" aria-hidden="true" />;
}
