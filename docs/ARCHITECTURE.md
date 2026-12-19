# Arquitectura de XARMAN

## Visión general

Xarman separa claramente **interfaz**, **núcleo local** y **servicios externos**:

```text
┌───────────────────────────── Interfaz (Edge app + React) ─────────────────────────────┐
│  HudCanvas (canvas 2D)   Chat + actividad   Mic push-to-talk   Modales (permisos,    │
│                                                                  ajustes, auditoría)   │
└───────────────▲───────────────────────────────────────────────┬────────────────────────┘
                │ SSE (agent-event, permission-request)          │ fetch + X-Xarman-Token
                │                                                ▼
┌───────────────┴──────────────────────── Núcleo local (Node.js, 127.0.0.1:4765) ──────┐
│ index.ts   → HTTP + estáticos + CSP + SSE + apertura de la ventana Edge              │
│ agent.ts   → prompt Xarman, bucle de tool calling, historial                         │
│ gate.ts    → clasificador sin herramientas SI/NO/DUDA para manos libres              │
│ tools.ts   → 11 herramientas reales con esquema y nivel de riesgo                     │
│ state.ts   → ajustes, memoria, historial, auditoría, secretos DPAPI                   │
│ events.ts  → bus SSE + broker de permisos con timeout                                │
│ voice.ts   → STT (OpenAI o Whisper local) · TTS (OpenAI o voz local de Edge/Windows)  │
│ llm.ts     → cliente /chat/completions compatible OpenAI (OpenAI, OpenCode Zen, etc.) │
└───────────────────────────────────────┬───────────────────────────────────────────────┘
                                        ▼
                       OpenAI · OpenCode Zen · OpenCode CLI (opcional)
```

## Decisiones de diseño

1. **Sin binarios nativos**: el entorno de desarrollo tiene Smart App Control activo, que bloquea ejecutables compilados localmente sin firma (Rust/Tauri, Electron). Node.js + Edge en modo app ofrece la misma sensación de app de escritorio y funciona bajo esa política. La frontera interfaz/núcleo está aislada por HTTP, así que migrar a Tauri más adelante solo requiere reemplazar la capa de ventana.
2. **Seguridad determinista**: los permisos no dependen del criterio del modelo; el backend decide según el riesgo declarado de cada herramienta y espera la respuesta del usuario.
3. **Proveedor intercambiable**: todo el tráfico de chat usa el formato OpenAI (`/chat/completions` con `tools`), de modo que cambiar de OpenAI a OpenCode Zen o a un modelo local es solo configuración.
4. **Híbrido con OpenCode**: el bucle local resuelve tareas rápidas con herramientas controladas; `delegate_to_opencode` deriva tareas largas al agente OpenCode CLI cuando está disponible.
5. **Un solo stream de eventos**: todas las actualizaciones en vivo (estado, llamadas a herramientas, resultados, permisos, expiraciones) viajan por SSE con eventos nombrados.

## Flujo de datos de una conversación

```text
Usuario → UI: escribe o dicta (MediaRecorder → base64 → /api/voice/transcribe)
UI → POST /api/chat {text}
  agent.sendMessage:
    resuelve proveedor + clave (descifrada solo en memoria)
    arma system prompt [IDENTIDAD + ENTORNO + MEMORIA + INSTRUCCIONES]
    bucle (máx. max_steps):
      LLM /chat/completions (messages + tools)
      ├─ tool_calls → por cada llamada:
      │     SSE agent-event tool_call
      │     si riesgo ≠ safe → SSE permission-request → espera /api/permission (180 s)
      │     ejecuta herramienta → append audit.jsonl
      │     SSE agent-event tool_result
      │     añade mensaje role=tool
      └─ content final → guarda historial → SSE agent-event done → HTTP 200 ChatReply
UI → si autoSpeak y voz activa → POST /api/voice/speech → Audio(mp3 base64)
```

## Endpoints de la API local

Todas requieren `X-Xarman-Token` (cabecera) o `token` en query para SSE.

| Método | Ruta | Descripción |
| --- | --- | --- |
| GET | `/api/health` | Comprobación de vida (sin token). |
| GET | `/api/events?token=…` | Stream SSE: `agent-event`, `permission-request`, `permission-resolved`. |
| GET/POST | `/api/settings` | Lee o guarda ajustes normalizados. |
| GET | `/api/secret-status` | Booleanos de claves configuradas. |
| POST | `/api/secret` | Cifra y guarda una API key. |
| DELETE | `/api/secret/:provider` | Elimina una API key. |
| POST | `/api/chat` | Ejecuta un turno completo del agente (una tarea a la vez). |
| GET | `/api/history` | Historial persistente user/assistant. |
| POST | `/api/conversation/new` | Limpia el historial. |
| POST | `/api/gate/classify` | Clasificador semántico sin herramientas: `{ text }` → `{ decision: "si" \\| "no" \\| "duda" }`. |
| POST | `/api/permission` | Responde a una solicitud de permiso. |
| GET | `/api/audit?limit=N` | Últimas N entradas de auditoría (orden inverso). |
| GET | `/api/memory` | Hechos recordados. |
| DELETE | `/api/memory/:category/:key` | Olvida un hecho. |
| POST | `/api/voice/transcribe` | Audio base64 → texto (OpenAI). |
| POST | `/api/voice/speech` | Texto → mp3 base64 (OpenAI). |

## Eventos SSE (`agent-event`)

| `kind` | Campos | Significado |
| --- | --- | --- |
| `status` | `status: "thinking"`, `step`, `max_steps` | El agente inicia un paso de razonamiento. |
| `tool_call` | `id`, `tool`, `args_summary`, `step` | El modelo solicitó una herramienta. |
| `tool_result` | `id`, `tool`, `ok`, `decision`, `summary` | Resultado tras permisos y ejecución. |
| `done` | `steps`, `provider`, `model` | Turno finalizado (la respuesta llega por HTTP). |
| `error` | `message` | Error del proveedor o del turno. |

## Archivos de datos (`%APPDATA%\Xarman`)

- `settings.json`: ajustes normalizados (nunca secretos).
- `secrets.dat`: mapa `cuenta → blob DPAPI base64`.
- `memory.json`: `{ facts: { categoría: { clave: valor } } }` (máx. 60 hechos, 300 caracteres por valor).
- `history.json`: últimos 40 mensajes; al prompt se envían como máximo 24.
- `audit.jsonl`: una línea JSON por ejecución de herramienta.

## Pruebas

- `tests/e2e-mock.mjs`: levanta un LLM simulado y el servidor real; valida token, DPAPI, SSE, permiso `allow_once`, sandbox de lectura, escritura real de archivo, auditoría e historial.
- `tests/tools-check.ts`: ejecuta directamente las herramientas locales (info del sistema, listado, lectura/escritura, búsqueda, bloqueo fuera del home, PowerShell, captura de pantalla, memoria y aviso de OpenCode ausente).
