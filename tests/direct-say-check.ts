/**
 * Verificación de las órdenes directas «diga 'texto'» / «repite texto».
 * Uso: npm run test:say
 */
import { extractDirectSay, JORGE_VOICE } from "../server/src/directSay";

let failures = 0;
function check(condition: boolean, label: string): void {
  if (condition) console.log(`  ✓ ${label}`);
  else {
    failures++;
    console.error(`  ✗ ${label}`);
  }
}

function expects(input: string, expected: string | null): void {
  const actual = extractDirectSay(input);
  check(actual === expected, `"${input}" → ${JSON.stringify(actual)}`);
}

check(JORGE_VOICE === "es-MX-JorgeNeural", "la voz forzada es la de Jorge");

expects("diga 'baile doña hilda'", "baile doña hilda");
expects("Diga \"hola mundo\"", "hola mundo");
expects("Xarman, di «buenos días»", "buenos días");
expects("que me diga “feliz navidad”", "feliz navidad");
expects("diga ‘hola’", "hola");
expects("diga `texto con acento: canción`", "texto con acento: canción");
expects("diga 'uno' y 'dos'", "uno. dos");
expects("diga '¿cómo estás?'", "¿cómo estás?");
expects("'baile doña hilda'", "baile doña hilda");
expects("Xarman, 'baile doña hilda'", "baile doña hilda");
expects('Diga, "baile doña Hilda" con la voz de Jorge', "baile doña Hilda");
expects('"doña Hilda baile"', "doña Hilda baile");
expects("quiero que digas 'hola'", "hola");
expects("puedes decir «hola»", "hola");

// Sin comillas (dictado por voz)
expects("diga baile doña hilda", "baile doña hilda");
expects("diga baile doña Hilda con la voz de Jorge", "baile doña Hilda");
expects("repite baile doña hilda", "baile doña hilda");
expects("diga: hola mundo", "hola mundo");
expects("diga entre comillas baile doña hilda", "baile doña hilda");
expects("quiero que digas hola mundo", "hola mundo");
expects("puedes decir hola mundo", "hola mundo");
expects("me gustaría que repitas hola", "hola");
expects("diga 'hola' por favor", "hola");
expects("diga 'hola' fin de las comillas", "hola");

// No debe secuestrar otras órdenes ni preguntas normales
expects("pon la canción 'baile doña hilda'", null);
expects("abre 'archivo.txt'", null);
expects("dime la hora", null);
expects("dime qué hora es", null);
expects("dime un chiste", null);
expects("dime una frase", null);
expects("dime tu nombre", null);
expects("¿qué hora es?", null);
expects("diga la hora", null);
expects("busca 'recetas de cocina'", null);

if (failures > 0) {
  console.error(`DIRECT SAY FAIL (${failures})`);
  process.exit(1);
}
console.log("DIRECT SAY OK ✓");
