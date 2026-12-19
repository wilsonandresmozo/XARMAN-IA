# Hoja de ruta — XARMAN

Estado actual: **v0.1.0 (MVP funcional)** — agente con herramientas reales, voz STT/TTS, permisos, sandbox, auditoría, memoria, HUD y arranque con un clic.

## Fase 1 — Completada (MVP)

- [x] Backend local Node.js + TypeScript con API autenticada por token y SSE.
- [x] Interfaz React con HUD animado en canvas, consola de chat y estados en vivo.
- [x] Agente con bucle de *tool calling*, límite de pasos e historial persistente.
- [x] 11 herramientas locales con esquema, riesgo y sandbox de carpeta de usuario.
- [x] Permisos en UI (`allow_once`, `allow_always` solo para `confirm`, `deny`) con timeout.
- [x] Secretos cifrados con DPAPI, auditoría JSONL y memoria editable.
- [x] Voz: dictado push-to-talk (`Ctrl+Espacio`) y respuestas habladas con voz configurable.
- [x] Proveedores: OpenAI, OpenCode Zen y endpoint personalizado compatible.
- [x] Lanzador de un clic (`Instalar.bat`, `Xarman.vbs`, acceso directo con icono).
- [x] Pruebas E2E con LLM simulado y verificación de herramientas.

## Fase 2 — Voz tipo Jarvis

- [x] Modo **manos libres** con detección de actividad de voz (VAD) en el navegador.
- [x] Dictado local sin claves con Whisper (faster-whisper) y voz local de Edge/Windows.
- [x] Activación por palabra clave («Xarman» y variantes), ventana de conversación, clasificador semántico `SI/NO/DUDA` sin herramientas y confirmación «¿Te refieres a mí, señor?».
- [ ] Detector de palabra de activación dedicado (openWakeWord/Porcupine) para activación instantánea sin esperar a que termine la frase.
- [ ] *Barge-in*: interrumpir la voz de Xarman hablando o con tecla de escape.
- [ ] Voz en tiempo real (OpenAI Realtime o Gemini Live) manteniendo el mismo bucle de herramientas.
- [ ] Atajos globales (funcionen aunque la ventana no tenga foco).

## Fase 3 — Más capacidades

- [ ] Navegador con Playwright (abrir, buscar, leer páginas, rellenar formularios).
- [ ] Control de música/Spotify y volumen del sistema.
- [ ] Correo y calendario (Gmail/Outlook/ICS).
- [ ] Visión: análisis de pantalla con modelos multimodales.
- [ ] Clima, noticias, búsquedas web y recetas.
- [ ] Herramientas de documentos (Word, PowerPoint, PDF) y organización de descargas.
- [ ] `delegate_to_opencode` con integración al servidor de OpenCode V2 (sesiones, eventos y permisos nativos) y servidores MCP.

## Fase 4 — Memoria y personalización

- [ ] Memoria semántica con SQLite + embeddings (recuerdo por relevancia).
- [ ] Resumen automático al cerrar sesión y consolidación de hechos.
- [ ] Perfiles/escenas (trabajo, estudio, ocio) con instrucciones y herramientas por contexto.
- [ ] Tareas programadas y proactividad (recordatorios, resúmenes del día).

## Fase 5 — Distribución y portafolio

- [ ] Empaquetado como instalador firmado (Tauri/NSIS) para evitar la dependencia de Node/Edge.
- [ ] Inicio automático con Windows desde Ajustes (crear/eliminar acceso directo de Startup).
- [ ] Capturas y demo en video para el README.
- [ ] Internacionalización (español/inglés) de la interfaz y las voces.
