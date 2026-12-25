/**
 * Detección de órdenes directas del tipo «diga 'texto'» / «repite texto».
 * Lo que el usuario pide decir se pronuncia tal cual con la voz de Jorge,
 * sin pasar por el modelo ni ejecutar herramientas.
 */

export const JORGE_VOICE = "es-MX-JorgeNeural";

const QUOTE_PAIRS: Array<[string, string]> = [
  ['"', '"'],
  ["'", "'"],
  ["“", "”"],
  ["‘", "’"],
  ["«", "»"],
  ["`", "`"],
  ["„", "“"],
];

interface QuoteScan {
  contents: string[];
  outside: string;
}

/** Extrae el contenido entre comillas y deja el texto exterior para detectar la intención. */
function scanQuotes(text: string): QuoteScan {
  const contents: string[] = [];
  let outside = "";
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    const pair = QUOTE_PAIRS.find(([open]) => open === ch);
    if (pair) {
      // Un apóstrofo dentro de una palabra (don't) no abre una cita.
      if (ch === "'" && i > 0 && /[\p{L}\p{N}]/u.test(text[i - 1])) {
        outside += ch;
        i++;
        continue;
      }
      const close = pair[1];
      const end = text.indexOf(close, i + 1);
      if (end > i + 1) {
        const inner = text.slice(i + 1, end).trim();
        if (inner) contents.push(inner);
        i = end + 1;
        continue;
      }
    }
    outside += ch;
    i++;
  }
  return { contents, outside };
}

const SAY_VERB_RE =
  /\b(?:decir|diga|digas|digan|digame|d[ií]game|dime|dices|dice|decime|dec[ií]|di|dilo|dila|decirlo|decirla|repite|repitas|repitan|repetir|pronuncia|pronuncies|pronunciar|recita|recites|recitar|lee|leas|leer|anuncia|anunciar|menciona|mencionar|recalca|recalcar|grita|gritar|susurra|susurrar|exclama|exclamar)\b/i;

const DIRECT_VERB_RE =
  /\b(?:diga|digas|digan|digame|d[ií]game|dime|dices|dice|decime|dec[ií]|di|repite|repitas|repitan|repetir|pronuncia|pronuncies|pronunciar|recita|recites|recitar|lee|leas|leer|decir)\b/i;

function joinQuoted(parts: string[]): string {
  let out = "";
  for (const part of parts) {
    const clean = part.trim();
    if (!clean) continue;
    if (!out) out = clean;
    else if (/[.!?…]$/.test(out)) out += ` ${clean}`;
    else out += `. ${clean}`;
  }
  return out;
}

function cleanPhrase(raw: string): string {
  let s = raw.trim();
  s = s.replace(/^["'“”‘’«»`]+|["'“”‘’«»`]+$/g, "").trim();
  // «diga hola con la voz de Jorge»: la indicación de voz no forma parte de la frase.
  s = s.replace(/\s*,?\s*(?:con|en|usando)\s+(?:la\s+)?voz\s+de\s+jorge\s*$/i, "").trim();
  s = s.replace(/^(?:en\s+voz\s+alta|en\s+voz\s+fuerte)\s+/i, "").trim();
  s = s.replace(/\s+(?:por\s+favor|gracias)\s*$/i, "").trim();
  s = s.replace(/\s+(?:fin\s+de\s+las\s+comillas|cierra\s+comillas|fin)\s*$/i, "").trim();
  return s;
}

function fold(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// Frases que parecen una pregunta/petición al asistente, no algo que deba repetir literal.
const NON_LITERAL_RE =
  /^(?:la\s+hora|el\s+tiempo|el\s+clima|la\s+fecha|el\s+dia|las\s+noticias|noticias|un\s+chiste|un\s+dato|una\s+frase|una\s+historia|un\s+poema|algo|lo\s+que|que|como|cuando|donde|quien|cual|cuanto|por\s+que|si|tu|tus|mi|mis|su|sus|la\s+verdad|el\s+significado|el\s+resultado)\b/;

/**
 * Devuelve el texto que XARMAN debe pronunciar con la voz de Jorge,
 * o null si el mensaje no es una orden de «decir» algo.
 */
export function extractDirectSay(raw: string): string | null {
  const text = String(raw ?? "").trim();
  if (!text) return null;

  const { contents, outside } = scanQuotes(text);
  const sayIntent = SAY_VERB_RE.test(outside);

  if (contents.length > 0) {
    const strippedOutside = outside.replace(/[\s,.;:!¡?¿()\-–—]+/g, "");
    const onlyQuotes = strippedOutside.length === 0;
    const onlyWakeAndQuotes = /^(?:xarman|xarma|oye|hola|por favor)[\s,.;:!¡?¿-]*$/i.test(
      outside.trim(),
    );
    if (sayIntent || onlyQuotes || onlyWakeAndQuotes) {
      return joinQuoted(contents);
    }
    return null;
  }

  // «diga entre comillas baile doña hilda» (cuando el dictado no escribe las comillas)
  const entre = text.match(/\bentre comillas\b[\s,.:;-]*([\s\S]+)$/i);
  if (entre && DIRECT_VERB_RE.test(text.slice(0, entre.index))) {
    const phrase = cleanPhrase(entre[1]);
    if (phrase && !/^(?:fin|nada)\b/i.test(phrase)) return phrase;
  }

  // «diga: baile doña hilda» / «repite: ...»
  const colon = text.match(
    /^(?:.{0,40}?)\b(?:diga|digas|digan|digame|d[ií]game|dime|dices|dice|decime|dec[ií]|di|repite|repitas|repitan|repetir|pronuncia|recita|lee|decir)\b\s*:\s*([\s\S]+)$/i,
  );
  if (colon) {
    const phrase = cleanPhrase(colon[1].replace(/^que\s+/i, ""));
    if (phrase) return phrase;
  }

  // «diga baile doña hilda» sin comillas (frecuente al dictar por voz).
  if (!/[?¿]/.test(text)) {
    const direct = text.match(
      /^(?:(?:oye|hola|xarman|xarma|por\s+favor)[\s,]+)*(?:(?:quiero|necesito|me\s+gustar[ií]a|puedes|podr[ií]as)\s+)?(?:que\s+)?(?:me\s+)?(?:diga|digas|digan|digame|d[ií]game|dime|dices|dice|decime|dec[ií]|di|repite|repitas|repitan|repetir|pronuncia|pronuncies|pronunciar|recita|recites|recitar|lee|leas|leer|decir)\b[\s,.:;-]+([\s\S]+)$/i,
    );
    if (direct) {
      const phrase = cleanPhrase(direct[1].replace(/^que\s+/i, ""));
      if (!phrase) return null;
      if (NON_LITERAL_RE.test(fold(phrase))) return null;
      return phrase;
    }
  }

  return null;
}
