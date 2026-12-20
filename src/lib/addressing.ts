/**
 * Reglas locales de activación (sin costo de API) para el modo manos libres:
 *  - Extractar la palabra de activación ("Xarman" y variantes que suele escribir Whisper).
 *  - Clasificar respuestas cortas de confirmación ("sí", "no", …).
 */

export type AddressingMode = "strict" | "followup" | "free";
export type GateDecision = "si" | "no" | "duda";
export type ConfirmationAnswer = "yes" | "no" | "unknown";

export interface WakeResult {
  matched: boolean;
  command: string;
}

const XARMAN_VARIANTS = [
  "xarman",
  "xarmán",
  "charman",
  "charmán",
  "sarman",
  "harman",
  "jarman",
  "sharman",
  "xar man",
  "zar man",
  "exarman",
  "xarmen",
  "xarmar",
];

const WAKE_FILLERS = new Set(["oye", "hey", "ey", "eh", "hola", "mira", "escucha", "ey"]);

export function normalizeText(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9ñ\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

interface Token {
  orig: string;
  norm: string;
}

function tokenize(text: string): Token[] {
  const raw = text.match(/\S+/g) ?? [];
  const tokens: Token[] = [];
  for (const orig of raw) {
    const norm = normalizeText(orig);
    if (norm) tokens.push({ orig, norm });
  }
  return tokens;
}

function variantsFor(wakeWord: string): string[][] {
  const base = normalizeText(wakeWord) || "xarman";
  const set = new Set<string>([base]);
  if (base === "xarman") {
    for (const variant of XARMAN_VARIANTS) set.add(variant);
  }
  return [...set].map((variant) => variant.split(" "));
}

function editDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const prev = new Array<number>(n + 1);
  const curr = new Array<number>(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= n; j++) prev[j] = curr[j];
  }
  return prev[n];
}

/** Compara una palabra transcrita con una palabra de activación, tolerando errores de Whisper. */
function wordMatches(token: string, word: string): boolean {
  if (token === word) return true;
  if (word === "xarman") {
    if (token.length < 4 || token.length > 10) return false;
    if (editDistance(token, "xarman") <= 1) return true;
    // Confusiones típicas de Whisper con el nombre inventado "Xarman".
    return /^(xarm|charm|sarm|harm|jarm|sharm|zarm|exarm)/.test(token);
  }
  if (word.length >= 4 && Math.abs(token.length - word.length) <= 1) {
    return editDistance(token, word) <= 1;
  }
  return false;
}

function matchVariantAt(tokens: Token[], start: number, variants: string[][]): number {
  for (const words of variants) {
    if (start + words.length > tokens.length) continue;
    if (words.length === 1) {
      if (wordMatches(tokens[start].norm, words[0])) return 1;
      continue;
    }
    let ok = true;
    for (let i = 0; i < words.length; i++) {
      if (tokens[start + i].norm !== words[i]) {
        ok = false;
        break;
      }
    }
    if (ok) return words.length;
  }
  return 0;
}

/**
 * Detecta si la frase empieza (o termina) con la palabra de activación.
 * Solo cuenta como activación si el nombre está al inicio (vocativo directo:
 * "Xarman, abre…" / "Oye Xarman, …") o al final ("abre…, Xarman").
 * Si el nombre aparece en medio de una frase ("ayer Xarman me abrió…") NO activa.
 */
export function extractWakeCommand(text: string, wakeWord = "Xarman"): WakeResult {
  const tokens = tokenize(text);
  if (tokens.length === 0) return { matched: false, command: "" };
  const variants = variantsFor(wakeWord);

  // 1) Inicio directo: "Xarman, ..."
  let matchedLen = matchVariantAt(tokens, 0, variants);
  if (matchedLen > 0) {
    const command = tokens
      .slice(matchedLen)
      .map((t) => t.orig)
      .join(" ")
      .replace(/^[,.;:¿?¡!\-]+/, "")
      .trim();
    return { matched: true, command };
  }

  // 2) Inicio con muletilla: "Oye Xarman, ..." / "Hey Xarman ..."
  if (tokens.length >= 2 && WAKE_FILLERS.has(tokens[0].norm)) {
    matchedLen = matchVariantAt(tokens, 1, variants);
    if (matchedLen > 0) {
      const command = tokens
        .slice(1 + matchedLen)
        .map((t) => t.orig)
        .join(" ")
        .replace(/^[,.;:¿?¡!\-]+/, "")
        .trim();
      return { matched: true, command };
    }
  }

  // 3) Al final como vocativo: "abre la puerta, Xarman"
  for (const words of variants) {
    const start = tokens.length - words.length;
    if (start <= 0) continue;
    if (matchVariantAt(tokens, start, [words]) === words.length) {
      const command = tokens
        .slice(0, start)
        .map((t) => t.orig)
        .join(" ")
        .replace(/[,.;:¿?¡!\-]+$/, "")
        .trim();
      return { matched: true, command };
    }
  }

  return { matched: false, command: "" };
}

const NO_RE =
  /^(no|nop|nel|nada|para nada|cancel|cancela|cancelalo|dejalo|olvidalo|no era|no es para ti|no gracias|no senor|no senora|era para otro|hablaba con otro|disculpa|perdon)\b/;
const YES_RE =
  /^(si|sip|sii+|claro|hazlo|adelante|correcto|dale|obvio|yes|ok|okay|de una|por supuesto|era para ti|es para ti|te hablo a ti|si hazlo|si por favor|si senor|si senora|eso era para ti|eso es para ti)\b/;
const YES_CONTAINS_RE = /\b(era|es) para ti\b/;

const INCOMPLETE_ENDINGS = new Set([
  "que",
  "de",
  "del",
  "para",
  "por",
  "a",
  "al",
  "en",
  "con",
  "sin",
  "un",
  "una",
  "unos",
  "unas",
  "el",
  "la",
  "los",
  "las",
  "mi",
  "mis",
  "tu",
  "tus",
  "su",
  "sus",
  "y",
  "o",
  "pero",
  "cuando",
  "como",
  "si",
  "lo",
  "le",
  "se",
  "me",
  "te",
  "nos",
  "necesito",
  "quiero",
  "puedes",
  "podrias",
  "gustaria",
  "ayudame",
]);

/**
 * Detecta frases que claramente siguen incompletas (terminan en conector,
 * artículo o preposición: "necesito que", "dime la información del"…).
 * Se usan para esperar la continuación en vez de enviarlas al agente.
 */
export function isIncompleteCommand(text: string): boolean {
  const normalized = normalizeText(text);
  if (!normalized) return true;
  const words = normalized.split(" ").filter(Boolean);
  if (words.length === 0) return true;
  return INCOMPLETE_ENDINGS.has(words[words.length - 1]);
}

/** Interpreta una respuesta corta del usuario a "¿Te refieres a mí, señor?". */
export function classifyConfirmation(text: string): ConfirmationAnswer {
  const normalized = normalizeText(text);
  if (!normalized) return "unknown";
  if (NO_RE.test(normalized)) return "no";
  if (YES_RE.test(normalized)) return "yes";
  if (YES_CONTAINS_RE.test(normalized)) return "yes";
  return "unknown";
}

/** Órdenes cortas que solo buscan detener o interrumpir a XARMAN (sin nueva tarea). */
export function isStopOnlyCommand(text: string): boolean {
  const normalized = normalizeText(text);
  if (!normalized) return false;
  return /^(no|nop|nada|detente|deten|para|parate|espera|esperate|silencio|callate|basta|cancelar|cancela|cancelalo|olvidalo|dejalo)$/.test(
    normalized,
  );
}

const DIRECT_ORDER_RE =
  /^(cierra|cerrar|abre|abrir|quita|quitar|cambia|cambiar|cambiate|pon|ponme|reproduce|reproduceme|sube|baja|silencia|mutea|pausa|reanuda|continua|sigue|busca|buscame|haz|hazme|dale|click|ve a|muestra|muestrame|dime|lee|revisa|guarda|escribe|borra|elimina|maximiza|minimiza|restaura|mueve|enfoca|selecciona|cancela|cancelar|detente|parate|espera|esperate)\b/;

/**
 * Heurística para aceptar como orden directa una frase que el clasificador marcó
 * como ambigua (DUDA) durante una interrupción: solo si empieza con un verbo de orden.
 */
export function looksLikeDirectOrder(text: string): boolean {
  const normalized = normalizeText(text);
  if (!normalized) return false;
  return DIRECT_ORDER_RE.test(normalized) || /\b(senor|por favor)\b/.test(normalized);
}

/** Frase breve de confirmación inmediata al recibir una orden hablada. */
export function buildVoiceAck(command: string): string {
  const raw = command.trim().replace(/[.!?¡¿]+$/g, "");
  const low = normalizeText(raw);
  if (!low) return "Entendido, señor.";
  const openMatch = raw.match(/^(?:abre|abreme|abrir|lanza|inicia|ejecuta)\s+(.+)$/i);
  if (openMatch) {
    const target = openMatch[1]
      .split(/\s+(?:y|para|por favor|luego)\b/i)[0]
      .trim();
    if (target) return `Entendido, señor. Abriendo ${target.slice(0, 50)}.`;
    return "Entendido, señor. Abriendo.";
  }
  const playMatch = raw.match(/^(?:reproduce|reproduceme|pon|ponme|escucha|toca)\s+(.+)$/i);
  if (playMatch) {
    const target = playMatch[1].replace(/\s+(?:por favor|en youtube)\s*$/i, "").trim();
    if (target) return `Entendido, señor. Buscando ${target.slice(0, 50)}.`;
    return "Entendido, señor. Buscando la música.";
  }
  if (/^(reproduce|pon|ponme|escucha|toca)\b/.test(low)) {
    return "Entendido, señor. Buscando la música.";
  }
  if (/^(cierra|cerrar)\b/.test(low)) return "Entendido, señor. Cerrando.";
  if (/^(cambia|cambiate|pasa|ve a|muevete)\b/.test(low)) return "Entendido, señor. Cambiando.";
  if (/^(busca|buscame|buscar)\b/.test(low)) return "Entendido, señor. Buscando.";
  if (/^(lee|dime|muestra|muestrame|revisa|lista)\b/.test(low)) return "Entendido, señor. Revisando.";
  if (/^(haz clic|dale click|haz click|click)\b/.test(low)) return "Entendido, señor. Haciendo clic.";
  return "Entendido, señor.";
}

/** Detecta si lo transcrito es probablemente eco de la propia voz de XARMAN. */
export function isLikelyEcho(transcript: string, spoken: string): boolean {
  const t = normalizeText(transcript);
  const s = normalizeText(spoken);
  if (!t || !s) return false;
  if (t.length >= 5 && s.includes(t)) return true;
  const words = t.split(" ").filter((w) => w.length > 1);
  if (words.length < 2) return false;
  const spokenWords = new Set(s.split(" "));
  const hits = words.filter((w) => spokenWords.has(w)).length;
  return hits / words.length >= 0.6;
}
