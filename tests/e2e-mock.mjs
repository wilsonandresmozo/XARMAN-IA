/**
 * Prueba end-to-end de Xarman sin consumir APIs reales (con permission_mode="ask" para validar confirmaciones):
 *  - Levanta un LLM simulado local (formato OpenAI) en el puerto 4899.
 *  - Levanta el servidor real de Xarman en el puerto 4798 con datos temporales.
 *  - Verifica: ajustes, cifrado DPAPI de la clave, stream SSE, permisos,
 *    ejecución de herramientas (segura + con confirmación + sandbox),
 *    auditoría y persistencia.
 *
 * Uso: npm run build:server && npm run test:e2e
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "xarman-e2e-"));
const PORT = 4798;
const MOCK_PORT = 4899;
const homeTestDir = path.join(os.homedir(), "XarmanSmokeTest");
const TEST_KEY = "sk-test-secret-1234567890";

let failures = 0;
function check(condition, label) {
  if (condition) {
    console.log(`  ✓ ${label}`);
  } else {
    failures++;
    console.error(`  ✗ ${label}`);
  }
}

// ---------------------------------------------------------------------------
// LLM simulado
// ---------------------------------------------------------------------------
let llmCalls = 0;
const mock = http.createServer((req, res) => {
  let body = "";
  req.on("data", (chunk) => (body += chunk));
  req.on("end", () => {
    if (req.url !== "/v1/chat/completions") {
      res.writeHead(404);
      res.end();
      return;
    }
    llmCalls++;
    const payload = JSON.parse(body || "{}");
    const toolResults = (payload.messages || []).filter((m) => m.role === "tool");

    let message;
    if (toolResults.length === 0) {
      message = {
        role: "assistant",
        content: null,
        tool_calls: [
          { id: "call_1", type: "function", function: { name: "get_system_info", arguments: "{}" } },
        ],
      };
    } else if (toolResults.length === 1) {
      message = {
        role: "assistant",
        content: null,
        tool_calls: [
          {
            id: "call_2",
            type: "function",
            function: {
              name: "write_text_file",
              arguments: JSON.stringify({
                path: "XarmanSmokeTest/hello.txt",
                content: "Hola desde Xarman",
              }),
            },
          },
        ],
      };
    } else if (toolResults.length === 2) {
      message = {
        role: "assistant",
        content: null,
        tool_calls: [
          {
            id: "call_3",
            type: "function",
            function: {
              name: "read_text_file",
              arguments: JSON.stringify({ path: "C:\\Windows\\win.ini" }),
            },
          },
        ],
      };
    } else {
      message = {
        role: "assistant",
        content: "Listo, señor. Revisé tu sistema y creé el archivo de prueba.",
      };
    }

    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message }] }));
  });
});
await new Promise((resolve) => mock.listen(MOCK_PORT, "127.0.0.1", resolve));

// ---------------------------------------------------------------------------
// Servidor Xarman
// ---------------------------------------------------------------------------
const server = spawn(
  process.execPath,
  [path.join(root, "server-dist", "index.cjs"), "--no-open"],
  {
    env: { ...process.env, XARMAN_DATA_DIR: dataDir, XARMAN_PORT: String(PORT) },
    stdio: ["ignore", "pipe", "pipe"],
  },
);
server.stdout.on("data", (d) => process.stdout.write(`[server] ${d}`));
server.stderr.on("data", (d) => process.stderr.write(`[server:err] ${d}`));

const base = `http://127.0.0.1:${PORT}`;

async function waitForHealth() {
  for (let i = 0; i < 80; i++) {
    try {
      const res = await fetch(`${base}/api/health`);
      if (res.ok) return;
    } catch {
      /* aún iniciando */
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error("El servidor de Xarman no inició a tiempo.");
}

let token = "";
async function api(pathname, options = {}) {
  const res = await fetch(`${base}${pathname}`, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      "X-Xarman-Token": token,
      ...(options.headers || {}),
    },
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
  return data;
}

try {
  await waitForHealth();
  const html = await (await fetch(`${base}/`)).text();
  token = /__XARMAN_TOKEN__="([a-f0-9]+)"/.exec(html)?.[1] ?? "";
  check(token.length === 48, "index.html inyecta el token de sesión");
  check((await fetch(`${base}/api/settings`)).status === 401, "API rechaza peticiones sin token");

  // Configurar proveedor personalizado apuntando al mock
  await api("/api/settings", {
    method: "POST",
    body: JSON.stringify({
      provider: "custom",
      model: "mock-model",
      custom_base_url: `http://127.0.0.1:${MOCK_PORT}/v1`,
      voice_enabled: true,
      voice_name: "onyx",
      stt_model: "gpt-4o-mini-transcribe",
      tts_model: "gpt-4o-mini-tts",
      max_steps: 8,
      opencode_command: "opencode",
      custom_instructions: "",
      permission_mode: "ask",
    }),
  });
  await api("/api/secret", {
    method: "POST",
    body: JSON.stringify({ provider: "custom", value: TEST_KEY }),
  });
  const status = await api("/api/secret-status");
  check(status.custom === true, "API key guardada y detectada");
  const secretsRaw = fs.readFileSync(path.join(dataDir, "secrets.dat"), "utf8");
  check(!secretsRaw.includes(TEST_KEY), "secrets.dat no contiene la clave en texto plano (DPAPI)");

  // Stream SSE + respuesta automática al permiso
  const sseRes = await fetch(`${base}/api/events?token=${encodeURIComponent(token)}`);
  const reader = sseRes.body.getReader();
  const decoder = new TextDecoder();
  const events = [];
  let buffer = "";

  const sseLoop = (async () => {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let idx;
        while ((idx = buffer.indexOf("\n\n")) >= 0) {
          const frame = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          let eventName = "message";
          let dataText = "";
          for (const line of frame.split("\n")) {
            if (line.startsWith("event:")) eventName = line.slice(6).trim();
            else if (line.startsWith("data:")) dataText += line.slice(5).trim();
          }
          if (!dataText) continue;
          const data = JSON.parse(dataText);
          events.push({ event: eventName, data });
          if (eventName === "permission-request" && data.tool === "write_text_file") {
            void api("/api/permission", {
              method: "POST",
              body: JSON.stringify({ id: data.id, decision: "allow_once" }),
            });
          }
        }
      }
    } catch {
      /* stream cerrado */
    }
  })();

  await new Promise((r) => setTimeout(r, 150));
  const reply = await api("/api/chat", {
    method: "POST",
    body: JSON.stringify({ text: "Revisa mi sistema y crea un archivo de prueba" }),
  });
  await new Promise((r) => setTimeout(r, 200));

  check(reply.reply.includes("Listo, señor"), "El agente devuelve la respuesta final");
  check(reply.steps === 4, `El agente completó 4 pasos (obtenidos: ${reply.steps})`);
  check(llmCalls === 4, `El LLM simulado recibió 4 llamadas (obtenidas: ${llmCalls})`);

  const agentEvents = events.filter((e) => e.event === "agent-event");
  const calls = agentEvents.filter((e) => e.data.kind === "tool_call").map((e) => e.data.tool);
  check(
    JSON.stringify(calls) === JSON.stringify(["get_system_info", "write_text_file", "read_text_file"]),
    `Eventos SSE de herramientas en orden (${calls.join(" → ")})`,
  );
  const permission = events.find(
    (e) => e.event === "permission-request" && e.data.tool === "write_text_file",
  );
  check(Boolean(permission), "Se solicitó confirmación para write_text_file");
  const results = agentEvents.filter((e) => e.data.kind === "tool_result");
  check(results[0]?.data.ok === true, "get_system_info se ejecutó correctamente");
  check(results[1]?.data.ok === true, "write_text_file se ejecutó tras aprobar el permiso");
  check(results[2]?.data.ok === false, "read_text_file fuera del home fue bloqueado por el sandbox");

  const written = path.join(homeTestDir, "hello.txt");
  check(
    fs.existsSync(written) && fs.readFileSync(written, "utf8") === "Hola desde Xarman",
    "El archivo se escribió con el contenido correcto",
  );

  const audit = await api("/api/audit");
  check(audit.length === 3, `Auditoría registró 3 acciones (obtenidas: ${audit.length})`);
  const writeAudit = audit.find((a) => a.tool === "write_text_file");
  check(writeAudit?.decision === "allow_once" && writeAudit?.ok === true, "Auditoría refleja el permiso allow_once");

  const history = await api("/api/history");
  check(history.length === 2, "Historial persistente guardó el turno user/assistant");

  await reader.cancel().catch(() => {});
  void sseLoop;
} catch (error) {
  failures++;
  console.error("Error inesperado en la prueba:", error);
} finally {
  server.kill();
  mock.close();
  try {
    fs.rmSync(dataDir, { recursive: true, force: true });
  } catch {
    /* ignorar */
  }
  try {
    fs.rmSync(homeTestDir, { recursive: true, force: true });
  } catch {
    /* ignorar */
  }
}

console.log(failures === 0 ? "\nE2E OK ✓" : `\nE2E con ${failures} fallo(s) ✗`);
process.exit(failures === 0 ? 0 : 1);
