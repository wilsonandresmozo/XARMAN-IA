import { chatCompletion, resolveProvider, type ResolvedProvider } from "./llm";
import type { Store } from "./state";

export type GateDecision = "si" | "no" | "duda";

const GATE_DEFAULT_MODELS: Record<string, string> = {
  opencode_go: "deepseek-v4.1-flash-fast",
  opencode: "deepseek-v4.1-flash-free",
  openai: "gpt-4.1-mini",
};

function gateProvider(store: Store): ResolvedProvider {
  const cfg = resolveProvider(store);
  const custom = store.settings.gate_model.trim();
  const model = custom || GATE_DEFAULT_MODELS[cfg.provider] || cfg.model;
  return { ...cfg, model };
}

function buildRecentContext(store: Store): string {
  // Solo los dos últimos turnos y recortados: el clasificador debe ser rápido y barato.
  const entries = store.history.slice(-2);
  const lines: string[] = [];
  for (const raw of entries) {
    if (!raw || typeof raw !== "object") continue;
    const message = raw as { role?: string; content?: unknown };
    if (
      (message.role === "user" || message.role === "assistant") &&
      typeof message.content === "string"
    ) {
      const who = message.role === "user" ? "Usuario" : "Xarman";
      lines.push(`${who}: ${message.content.replace(/\s+/g, " ").slice(0, 160)}`);
    }
  }
  return lines.join("\n") || "(sin historial reciente)";
}

/**
 * Clasificador semántico SIN herramientas: decide si una frase escuchada durante la
 * ventana de conversación va dirigida a Xarman (SI), es ajena (NO) o es ambigua (DUDA).
 * Usa un modelo rápido del proveedor activo (configurable con settings.gate_model).
 */
export async function classifyAddressing(store: Store, text: string): Promise<GateDecision> {
  const cfg = gateProvider(store);
  const cleanText = text.replace(/"/g, "'").replace(/\s+/g, " ").trim().slice(0, 1000);
  if (!cleanText) return "no";

  const system = `Eres el filtro de activación de Xarman, un asistente personal de escritorio.
Tu única tarea es decidir si el texto transcrito por el micrófono está dirigido a Xarman como continuación de la conversación, una orden o una pregunta para él.
Responde SIEMPRE con una sola palabra en mayúsculas: SI, NO o DUDA. No expliques nada ni uses herramientas.

Criterios:
- SI: el texto claramente le habla a Xarman (orden, pregunta, petición o respuesta coherente con lo que Xarman acaba de decir).
- NO: claramente es una conversación con otra persona, televisión, música, ruido o algo ajeno a Xarman.
- DUDA: podría ser para Xarman pero no es claro (frase corta y suelta que podría ser para otro, mención ambigua o cambio brusco de tema sin llamarlo por su nombre).

Contexto reciente de la conversación con Xarman:
${buildRecentContext(store)}

Texto escuchado ahora: "${cleanText}"`;

  const message = await chatCompletion(
    cfg,
    [
      { role: "system", content: system },
      { role: "user", content: "Clasifica el texto escuchado. Responde solo: SI, NO o DUDA." },
    ],
    undefined,
    { sessionId: store.sessionId, timeoutMs: 25_000 },
  );

  const raw = typeof message.content === "string" ? message.content : "";
  const normalized = raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase();
  const found = normalized.match(/\b(SI|NO|DUDA)\b/g) ?? [];
  const unique = [...new Set(found)];
  if (unique.length !== 1) return "duda";
  if (unique[0] === "SI") return "si";
  if (unique[0] === "NO") return "no";
  return "duda";
}
