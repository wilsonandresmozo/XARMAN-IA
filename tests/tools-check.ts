/**
 * Verificación directa de herramientas locales (sin LLM).
 * Uso: npm run test:tools
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/src/state";
import {
  executeTool,
  extractFirstYoutubeVideoId,
  isYoutubeWindowTitle,
  openaiTools,
  resolveApplication,
} from "../server/src/tools";

let failures = 0;
function check(condition: boolean, label: string): void {
  if (condition) console.log(`  ✓ ${label}`);
  else {
    failures++;
    console.error(`  ✗ ${label}`);
  }
}

async function main(): Promise<void> {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "xarman-tools-"));
  const testDir = path.join(os.homedir(), "XarmanToolCheck");
  const store = new Store(dataDir);
  store.settings.opencode_command = "opencode-inexistente-xyz";

  try {
    const schemas = JSON.stringify(openaiTools());
    check(
      !/"type":"(OBJECT|STRING|INTEGER|BOOLEAN|NUMBER|ARRAY)"/.test(schemas) &&
        schemas.includes('"type":"object"'),
      "los esquemas de herramientas usan JSON Schema en minúsculas",
    );
    check(
      ["manage_window", "inspect_window", "read_screen", "mouse_action", "keyboard_action"].every(
        (name) => schemas.includes(`"name":"${name}"`),
      ),
      "las herramientas de control de ventanas, pantalla, ratón y teclado están registradas",
    );
    check(
      ["self_modify", "restart_xarman", "set_bass_boost"].every((name) =>
        schemas.includes(`"name":"${name}"`),
      ),
      "las herramientas de automodificación, reinicio y modo bajo están registradas",
    );

    const opencode = resolveApplication("opencode");
    check(
      Boolean(opencode && fs.existsSync(opencode.target)),
      "open_application resuelve OpenCode instalado",
    );
    const notepad = resolveApplication("bloc de notas");
    check(Boolean(notepad), "open_application resuelve el bloc de notas");
    check(
      resolveApplication("app-inexistente-xyz") === null,
      "open_application no finge apps inexistentes",
    );

    check(
      extractFirstYoutubeVideoId(
        'ytInitialData={"contents":{"videoId":"dQw4w9WgXcQ","title":"x"}}',
      ) === "dQw4w9WgXcQ",
      "play_music extrae el primer ID de video de YouTube",
    );
    check(
      extractFirstYoutubeVideoId("https://www.youtube.com/watch?v=abcDEF12345&amp;t=1") ===
        "abcDEF12345",
      "play_music reconoce enlaces watch?v=",
    );
    check(extractFirstYoutubeVideoId("sin videos aqui") === null, "play_music no inventa IDs");
    check(
      isYoutubeWindowTitle("(1746) Rata Blanca - Talisman (AUDIO) - YouTube - Brave") &&
        isYoutubeWindowTitle("YouTube - Brave") &&
        isYoutubeWindowTitle("YouTube Music - Brave") &&
        !isYoutubeWindowTitle("How to use YouTube - Google Search") &&
        !isYoutubeWindowTitle("XARMAN — Asistente Personal"),
      "play_music reconoce ventanas de YouTube para reutilizarlas",
    );

    const windows = await executeTool(store, "list_open_windows", {});
    check(
      windows.includes("Pantalla:") && windows.includes("|"),
      "list_open_windows lista ventanas con pantalla, proceso y título",
    );

    let badAction = false;
    try {
      await executeTool(store, "manage_window", { action: "accion-invalida" });
    } catch (error) {
      badAction = String(error).includes("no válida");
    }
    check(badAction, "manage_window rechaza acciones no válidas");

    let missingWindow = false;
    try {
      await executeTool(store, "inspect_window", { window: "ventana-inexistente-xarman-xyz" });
    } catch (error) {
      missingWindow = String(error).includes("No encontre");
    }
    check(missingWindow, "inspect_window informa cuando la ventana no existe");

    let badCoords = false;
    try {
      await executeTool(store, "mouse_action", { action: "click", x: 999999, y: 999999 });
    } catch (error) {
      badCoords = String(error).includes("fuera de la pantalla");
    }
    check(badCoords, "mouse_action rechaza coordenadas fuera de la pantalla sin mover el ratón");

    let badKeys = false;
    try {
      await executeTool(store, "keyboard_action", { action: "press", keys: "tecla-invalida-xyz" });
    } catch (error) {
      badKeys = String(error).includes("no reconocida");
    }
    check(badKeys, "keyboard_action rechaza combinaciones de teclas desconocidas");

    const ocr = await executeTool(store, "read_screen", {});
    check(
      ocr.includes("OCR") && (ocr.includes("líneas") || ocr.includes("No se detectó texto")),
      "read_screen lee el texto de la pantalla con OCR",
    );

    const closed = await executeTool(store, "close_application", { name: "explorer" });
    check(
      closed.includes("protegido") || closed.includes("No habia"),
      "close_application protege procesos del sistema",
    );

    const info = JSON.parse(await executeTool(store, "get_system_info", {}));
    check(typeof info.sistema_operativo === "string", "get_system_info devuelve sistema operativo");
    check(Array.isArray(info.discos) && info.discos.length > 0, "get_system_info detecta discos");

    const listing = await executeTool(store, "list_directory", { path: "~" });
    check(listing.includes("Carpeta:"), "list_directory lista la carpeta del usuario");

    await executeTool(store, "write_text_file", {
      path: "XarmanToolCheck/nota.txt",
      content: "hola xarman",
    });
    const read = await executeTool(store, "read_text_file", { path: "XarmanToolCheck/nota.txt" });
    check(read.includes("hola xarman"), "write_text_file + read_text_file funcionan");

    const search = await executeTool(store, "search_files", {
      query: "nota",
      path: "XarmanToolCheck",
    });
    check(search.includes("nota.txt"), "search_files encuentra el archivo creado");

    let blocked = false;
    try {
      await executeTool(store, "write_text_file", {
        path: "C:\\Windows\\xarman-should-not-exist.txt",
        content: "x",
      });
    } catch {
      blocked = true;
    }
    check(blocked, "write_text_file bloquea rutas fuera de la carpeta del usuario");

    const ps = await executeTool(store, "run_powershell", {
      command: "Write-Output 'hola-xarman'",
    });
    check(
      ps.includes("hola-xarman") && ps.includes("[exit code: 0]"),
      "run_powershell ejecuta y captura salida",
    );

    let blockedFormat = false;
    try {
      await executeTool(store, "run_powershell", { command: "format C:" });
    } catch (error) {
      blockedFormat = String(error).includes("Bloqueado automáticamente");
    }
    check(blockedFormat, "modo autónomo bloquea comandos catastróficos (format C:)");

    let blockedDelete = false;
    try {
      await executeTool(store, "run_powershell", {
        command: "Remove-Item -Recurse -Force C:\\",
      });
    } catch (error) {
      blockedDelete = String(error).includes("Bloqueado automáticamente");
    }
    check(blockedDelete, "modo autónomo bloquea borrado de la raíz del disco");

    const normalCommand = await executeTool(store, "run_powershell", {
      command: "Get-ChildItem $env:TEMP -ErrorAction SilentlyContinue | Select-Object -First 1 | Out-Null; Write-Output 'ok'",
    });
    check(normalCommand.includes("ok"), "comandos normales no se bloquean por error");

    const shot = await executeTool(store, "take_screenshot", {});
    const shotPath = shot.replace("Captura guardada en: ", "").trim();
    check(fs.existsSync(shotPath), "take_screenshot guarda una captura PNG");
    try {
      fs.unlinkSync(shotPath);
    } catch {
      /* ignorar */
    }

    await executeTool(store, "remember_fact", {
      category: "identity",
      key: "nombre",
      value: "Wilson",
    });
    check(store.formatMemoryForPrompt().includes("Wilson"), "remember_fact guarda en memoria");

    let opencodeMissing = false;
    try {
      await executeTool(store, "delegate_to_opencode", { goal: "hola" });
    } catch (error) {
      opencodeMissing = String(error).includes("no está instalado");
    }
    check(opencodeMissing, "delegate_to_opencode avisa si OpenCode CLI no está instalado");
  } catch (error) {
    failures++;
    console.error("Error inesperado:", error);
  } finally {
    try {
      fs.rmSync(testDir, { recursive: true, force: true });
    } catch {
      /* ignorar */
    }
    try {
      fs.rmSync(dataDir, { recursive: true, force: true });
    } catch {
      /* ignorar */
    }
  }
}

main().then(() => {
  console.log(failures === 0 ? "\nTOOLS OK ✓" : `\nTOOLS con ${failures} fallo(s) ✗`);
  process.exit(failures === 0 ? 0 : 1);
});
