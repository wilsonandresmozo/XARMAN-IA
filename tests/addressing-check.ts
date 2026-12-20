/**
 * Verificación de las reglas locales de activación (palabra clave y confirmaciones).
 * Uso: npm run test:addressing
 */
import {
  buildVoiceAck,
  classifyConfirmation,
  extractWakeCommand,
  isIncompleteCommand,
  isLikelyEcho,
  isStopOnlyCommand,
  looksLikeDirectOrder,
} from "../src/lib/addressing";

let failures = 0;
function check(condition: boolean, label: string): void {
  if (condition) console.log(`  ✓ ${label}`);
  else {
    failures++;
    console.error(`  ✗ ${label}`);
  }
}

const wake = (text: string) => extractWakeCommand(text, "Xarman");

let r = wake("Xarman, dime la información de mi PC");
check(r.matched && r.command === "dime la información de mi PC", "inicio directo con coma");

r = wake("Oye Xarman abre el bloc de notas");
check(r.matched && r.command === "abre el bloc de notas", "inicio con muletilla (oye)");

r = wake("Hey Xarman, ¿qué hora es?");
check(r.matched && r.command === "qué hora es?", "inicio con hey y signos");

r = wake("Charman abre el explorador");
check(r.matched && r.command === "abre el explorador", "variante de Whisper (Charman)");

r = wake("Xarmán, dime la RAM libre");
check(r.matched && r.command === "dime la RAM libre", "variante con tilde");

r = wake("Xarmen, dime la hora");
check(r.matched && r.command === "dime la hora", "fuzzy: Xarmen");

r = wake("Sarmon abre la calculadora");
check(r.matched && r.command === "abre la calculadora", "fuzzy: Sarmon");

r = wake("Exarman, información del PC");
check(r.matched && r.command === "información del PC", "fuzzy: Exarman");

r = wake("Mañana abre la calculadora");
check(!r.matched, "palabra parecida que no es el nombre no activa");

r = wake("Abre la calculadora, Xarman");
check(r.matched && r.command === "Abre la calculadora", "vocativo al final");

r = wake("Xarman");
check(r.matched && r.command === "", "solo el nombre (sin orden)");

r = wake("Abre el bloc de notas");
check(!r.matched, "orden sin nombre no activa");

r = wake("Ayer Xarman me abrió un archivo");
check(!r.matched, "nombre en medio de una frase no activa");

r = wake("Le dije a Xarman que abriera el archivo");
check(!r.matched, "mención indirecta no activa");

check(classifyConfirmation("Sí") === "yes", "confirmación: sí");
check(classifyConfirmation("sí, hazlo") === "yes", "confirmación: sí, hazlo");
check(classifyConfirmation("Era para ti, Xarman") === "yes", "confirmación: era para ti");
check(classifyConfirmation("No") === "no", "negación: no");
check(classifyConfirmation("No era para ti") === "no", "negación: no era para ti");
check(classifyConfirmation("Olvídalo") === "no", "negación: olvídalo");
check(classifyConfirmation("¿Qué?") === "unknown", "respuesta no concluyente");

check(isIncompleteCommand("necesito que") === true, "frase incompleta: 'necesito que'");
check(isIncompleteCommand("necesito que me abras") === false, "frase completa: 'necesito que me abras'");
check(isIncompleteCommand("dime la información del") === true, "frase incompleta: 'del'");
check(isIncompleteCommand("abre el bloc de notas") === false, "frase completa: abrir bloc de notas");
check(isIncompleteCommand("") === true, "texto vacío se considera incompleto");

check(buildVoiceAck("abre youtube") === "Entendido, señor. Abriendo youtube.", "ack para abrir app");
check(
  buildVoiceAck("abre el bloc de notas y escribe hola") === "Entendido, señor. Abriendo el bloc de notas.",
  "ack recorta la orden compuesta",
);
check(
  buildVoiceAck("reproduce una canción") === "Entendido, señor. Buscando una canción.",
  "ack para música con nombre",
);
check(
  buildVoiceAck("pon Rata Blanca Talismán por favor") === "Entendido, señor. Buscando Rata Blanca Talismán.",
  "ack para música recorta 'por favor'",
);
check(buildVoiceAck("hazme un resumen") === "Entendido, señor.", "ack genérica");
check(isStopOnlyCommand("No, detente") === false, "stop solo: frase con más palabras no");
check(isStopOnlyCommand("detente") === true, "stop solo: detente");
check(isStopOnlyCommand("cancela") === true, "stop solo: cancela");
check(isStopOnlyCommand("cierra eso") === false, "stop solo: cierra eso es una orden");
check(
  isLikelyEcho("contenido de la carpeta documentos", "el contenido de la carpeta documentos tiene tres archivos") === true,
  "eco detectado cuando lo transcrito está dentro de lo hablado",
);
check(
  isLikelyEcho("cierra eso", "el contenido de la carpeta documentos tiene tres archivos") === false,
  "interrupción real no se confunde con eco",
);
check(looksLikeDirectOrder("cierra eso") === true, "orden directa: cierra eso");
check(looksLikeDirectOrder("cambia de canción") === true, "orden directa: cambia de canción");
check(looksLikeDirectOrder("No, ahí no es") === false, "no se asume orden por un 'no' suelto");
check(looksLikeDirectOrder("¿Tú qué opinas?") === false, "pregunta ambigua no es orden directa");

console.log(failures === 0 ? "\nADDRESSING OK ✓" : `\nADDRESSING con ${failures} fallo(s) ✗`);
process.exit(failures === 0 ? 0 : 1);
