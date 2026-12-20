import type { ProviderId, Store } from "./state";

export const OPENAI_BASE_URL = "https://api.openai.com/v1";

export interface ResolvedProvider {
  provider: ProviderId;
  baseUrl: string;
  apiKey: string;
  model: string;
}

export function extractError(body: string): string {
  try {
    const parsed = JSON.parse(body);
    const msg =
      parsed?.error?.message ?? parsed?.message ?? parsed?.detail ?? null;
    if (typeof msg === "string" && msg.trim()) return msg.slice(0, 400);
  } catch {
    /* no es JSON */
  }
  const clean = body.trim();
  return clean ? clean.slice(0, 300) : "sin detalle";
}

/** Resuelve el proveedor de chat activo y recupera su API key descifrada (solo en memoria). */
export function resolveProvider(store: Store): ResolvedProvider {
  const settings = store.settings;
  const provider = settings.provider;
  let baseUrl: string;
  let account: string;
  let defaultModel: string;

  switch (provider) {
    case "openai":
      baseUrl = OPENAI_BASE_URL;
      account = "openai_api_key";
      defaultModel = "gpt-4.1";
      break;
    case "opencode_go":
      baseUrl = "https://opencode.ai/inference/go/v1";
      account = "opencode_api_key";
      defaultModel = "deepseek-v4.1-flash";
      break;
    case "opencode":
      baseUrl = "https://opencode.ai/zen/v1";
      account = "opencode_api_key";
      defaultModel = "deepseek-v4.1-flash-free";
      break;
    case "custom":
      baseUrl = settings.custom_base_url.trim().replace(/\/+$/, "");
      account = "custom_api_key";
      defaultModel = "";
      break;
    default:
      throw new Error(`Proveedor desconocido: ${String(provider)}`);
  }

  if (!baseUrl) {
    throw new Error("Configura la URL base del proveedor personalizado en Ajustes.");
  }

  const apiKey = store.secrets.get(account);
  if (!apiKey) {
    throw new Error(
      `Falta la API key de ${provider}. Ábrela en Ajustes para guardarla de forma segura.`,
    );
  }
  if (provider === "openai" && apiKey.startsWith("oc_sk_")) {
    throw new Error(
      "La clave guardada en OpenAI parece ser de OpenCode (oc_sk_...). Elimínala de la fila OpenAI y pégala en la fila OpenCode Zen.",
    );
  }

  const model = settings.model.trim() || defaultModel;
  if (!model) throw new Error("Configura un modelo en Ajustes.");

  return { provider, baseUrl, apiKey, model };
}

async function providerFetch(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  externalSignal?: AbortSignal,
): Promise<Response> {
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = externalSignal ? AbortSignal.any([timeout, externalSignal]) : timeout;
  try {
    return await fetch(url, { ...init, signal });
  } catch (error) {
    const err = error as { name?: string; message?: string };
    if (externalSignal?.aborted) {
      throw new Error("Solicitud cancelada por el usuario.");
    }
    if (err?.name === "TimeoutError" || err?.name === "AbortError") {
      throw new Error("El proveedor tardó demasiado en responder (tiempo de espera agotado).");
    }
    throw new Error(`No se pudo conectar con el proveedor: ${err?.message ?? "error de red"}`);
  }
}

/**
 * Llama a POST {baseUrl}/chat/completions (formato OpenAI, compatible con OpenCode Zen).
 * Devuelve el objeto `message` del primer choice.
 */
export async function chatCompletion(
  cfg: ResolvedProvider,
  messages: unknown[],
  tools?: unknown[],
  opts: { sessionId?: string; timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<Record<string, unknown>> {
  const body: Record<string, unknown> = { model: cfg.model, messages };
  if (tools && tools.length > 0) {
    body.tools = tools;
    body.tool_choice = "auto";
  }

  const headers: Record<string, string> = {
    Authorization: `Bearer ${cfg.apiKey}`,
    "Content-Type": "application/json",
    "User-Agent": "xarman/0.1",
  };
  if (cfg.provider === "opencode_go") {
    // OpenCode Go pide un ID de sesión estable por conversación para enrutado y caché.
    headers["x-opencode-session"] = opts.sessionId || "xarman-session";
  }

  const res = await providerFetch(
    `${cfg.baseUrl}/chat/completions`,
    {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    },
    opts.timeoutMs ?? 120_000,
    opts.signal,
  );

  const text = await res.text();
  if (!res.ok) {
    throw new Error(`El proveedor respondió ${res.status}: ${extractError(text)}`);
  }

  let data: { choices?: Array<{ message?: Record<string, unknown> }> };
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("El proveedor devolvió una respuesta JSON inválida.");
  }

  const message = data?.choices?.[0]?.message;
  if (!message) throw new Error("El proveedor no devolvió ningún mensaje.");
  return message;
}

export { providerFetch };
