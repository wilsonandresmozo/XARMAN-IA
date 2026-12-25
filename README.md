# XARMAN

**Asistente personal de escritorio con IA, voz y control autónomo del PC — al estilo Jarvis.**

XARMAN es una aplicación de escritorio para Windows que conversa contigo por texto o voz, ejecuta acciones reales en tu equipo (abrir aplicaciones, leer y escribir archivos, ejecutar PowerShell, tomar capturas, recordar hechos) y puede delegar tareas complejas a agentes autónomos como OpenCode. Todo con **permisos por niveles, sandbox de archivos, cifrado de claves y auditoría de cada acción**.

> Proyecto personal de **Wilson Andres Mozo** — pensado también como pieza de portafolio.

---

## Características

- **HUD estilo Jarvis**: núcleo animado en canvas que reacciona al estado del asistente (en espera, escuchando, procesando, ejecutando, hablando) + consola de chat con actividad de herramientas en tiempo real. La animación ocupa ~61 % de la ventana (chat compacto) y hay un **orbe 3D flotante** (ventana transparente sin bordes ni barra de título: solo se ve la esfera animada, abajo a la derecha) que **aparece automáticamente cuando la ventana principal de XARMAN deja de estar en primer plano** (minimizada o al cambiar a otra app como YouTube o Steam) y se oculta al volver a XARMAN; refleja en vivo el estado del asistente con colores y energía, al hacer clic en él se restaura la ventana principal y con clic derecho aparece un menú para «Abrir XARMAN» u «Ocultar orbe».
- **Voz bidireccional sin claves obligatorias**: dictado **push-to-talk** (mantén pulsado el micrófono o `Ctrl+Espacio`) y modo **manos libres** con detección de voz (VAD). En manos libres XARMAN **solo obedece si lo llamas por su nombre** («Xarman, …»); tras responder abre una ventana de conversación donde un clasificador semántico sin herramientas decide entre ejecutar (`SI`), ignorar en silencio (`NO`) o preguntarte *«¿Te refieres a mí, señor?»* (`DUDA`). Con clave de OpenAI usa STT/TTS premium; sin ella dicta con **Whisper local** (faster-whisper) y habla con **voces neuronales de Microsoft** (`es-MX-JorgeNeural` por defecto, más Gonzalo, Álvaro…), con respaldo automático en la voz local **Piper** (`es_MX-ald-medium`) y en la voz SAPI de Windows. En Ajustes → Voz hay botón **Probar voz** para escuchar antes de guardar. XARMAN sigue escuchando mientras habla o ejecuta tareas sin cortarse de inmediato: si oye una voz de fondo (TV, otra persona) sigue con lo suyo, y si la frase va dirigida a él se detiene para atenderte, corregirlo o recibir otra orden (o decir «detente»); al llamarlo solo por su nombre responde «¿Sí, señor?» y queda listo para captar la orden; y al recibir una orden confirma al instante («Entendido, señor. Abriendo…») con avisos de progreso si la tarea tarda.
- **Micrófono configurable y reconexión automática**: elige el micrófono o deja **Automático** (sigue el predeterminado de Windows), ajusta la sensibilidad del detector de voz (1–10), activa/desactiva cancelación de eco, supresión de ruido y volumen automático, y pruébalo con un medidor en vivo. Si quitas o conectas un set de audio, XARMAN **se reconecta solo** (p. ej. pasa al micrófono integrado de la laptop y vuelve al set al conectarlo), sin reiniciar la app.
- **Modo guardián anti-tamper (diversión)**: si alguien mueve físicamente el mouse o toca el teclado del PC, la **esfera roja** se vuelve gigante a pantalla completa con el texto «¡Me estás tocando sin autorización!» y no se puede minimizar ni cerrar desde el PC; la alarma es **silenciosa** (sin voz, para no interrumpir la música) y XARMAN también se pone rojo en el HUD y el celular. Sigue bloqueada hasta que lo autorices desde el celular («Te autorizo» o diciendo «te autorizo»). Ignora los movimientos y teclas que el propio XARMAN genera al manejar la música.
- **Control remoto desde el celular (red local)**: PWA móvil con la **misma esfera** en el celular, órdenes por **voz** (push-to-talk) o texto, botones rápidos de música (anterior, play/pausa, siguiente, volumen, silencio) y respuestas habladas en el celular. Se empareja con un **QR + código de 6 dígitos** y funciona por Wi-Fi (HTTP para texto/botones y HTTPS con certificado local propio para micrófono e instalación como app). No usa Bluetooth ni abre puertos a internet.
- **Decir frases con la voz de Jorge**: pídele desde el PC o el celular «diga 'baile doña hilda'» (o «repite …», «diga entre comillas …»); XARMAN pronuncia exactamente lo que esté entre comillas con la voz **Jorge** (`es-MX-JorgeNeural`) en los altavoces del PC, sin pasar por el modelo y sin agregar saludos, «señor» ni confirmaciones: solo la frase. También funciona si el dictado no escribe las comillas.
- **Identificación de voz local (huella de voz)**: en Ajustes → Voz registras tu voz con 3 frases (modelo CAM++ ONNX de 27 MB, 100 % local sin internet). Con **«Obedecer solo a mi voz»** activo, en manos libres XARMAN verifica cada frase contra tu huella y solo obedece (y solo se deja interrumpir) por tu voz: la TV o tu esposa se ignoran en silencio, incluso si dicen «Xarman». El micrófono manual (botón o `Ctrl+Espacio`) siempre funciona. La huella es un vector matemático (no se guarda audio) y se puede probar o borrar desde Ajustes.
- **Agente autónomo real**: bucle de *tool calling* (`planificar → ejecutar → observar → responder`) con modelo configurable, límite de pasos y manejo de errores.
- **Control total de ventanas y pantalla**: lista y enfoca cualquier ventana (incluidas varias ventanas del mismo navegador como Brave), las minimiza/maximiza/restaura/cierra/mueve, cambia entre ventanas, lee la interfaz con **UI Automation** (`inspect_window`) o el texto visible con **OCR de Windows** (`read_screen`) y actúa con **ratón y teclado reales** (`mouse_action`, `keyboard_action`): hacer clic en un video de YouTube, abrir la biblioteca de Steam, escribir en cualquier app o usar atajos de teclado. Un **agente de escritorio persistente** mantiene UI Automation/OCR cargados para responder en milisegundos.
- **Multi-proveedor compatible OpenAI**: OpenAI, OpenCode Go (suscripción mensual), OpenCode Zen (modelos gratuitos y de pago) o cualquier endpoint propio (Ollama, LM Studio, OpenRouter…).
- **Híbrido con OpenCode**: herramienta `delegate_to_opencode` para delegar tareas largas de programación/edición al CLI de OpenCode si está instalado.
- **Modo bajo (Bass Boost) con Equalizer APO**: botón/orden para realzar graves en todo el audio del PC. Con Equalizer APO instalado, XARMAN escribe el preset de bajos en `config\xarman_bass.txt` y lo activa o desactiva al instante; hay botón en la barra de la ventana principal, botón `≈` en los controles rápidos del celular y la herramienta `set_bass_boost` («modo bajo», «más bajo», «quita el bajo»).
- **Automodificación**: XARMAN puede modificar su propio código fuente con `self_modify` (interfaz React, servidor Node, scripts, pruebas y documentación) siguiendo instrucciones en lenguaje natural; el agente OpenCode CLI hace los cambios dentro de la carpeta del proyecto, pasa `npm run typecheck` y `npm run build`, y `restart_xarman` reinicia la app para aplicar la versión nueva. Detecta automáticamente el OpenCode CLI de OpenCode Desktop (`%LOCALAPPDATA%\\Programs\\ai.opencode.desktop\\opencode-cli.exe`).
- **Autonomía configurable (Ajustes → Agente y seguridad)**:
  - 🟢 `safe`: lectura, abrir apps/webs, `play_music`, capturas, info del PC → siempre automático.
  - **Modo Autónomo (por defecto)**: también cierra apps, escribe archivos y ejecuta PowerShell **sin pedir permiso** (para usarlo desde otra habitación). Guardarraíles: PowerShell bloquea automáticamente comandos catastróficos (formatear discos, `diskpart`, borrar `Windows`/raíz/`Users`, desactivar seguridad…), el sandbox de archivos sigue activo y todo queda en auditoría.
  - **Semi-autónomo**: `confirm` automático, PowerShell pregunta; **Preguntar siempre**: confirmación para todo lo sensible (🟡/🔴).
- **Sandbox de archivos**: todas las rutas se resuelven con `realpath` y se bloquea cualquier acceso fuera de la carpeta del usuario.
- **Seguridad de secretos**: API keys cifradas con **DPAPI de Windows** (CurrentUser), nunca se devuelven al frontend ni se guardan en el repositorio.
- **Auditoría y memoria**: registro JSONL de cada herramienta ejecutada (decisión, duración, resultado) y memoria persistente del usuario editable desde la UI.
- **Arranque con un clic**: `Instalar.bat` + acceso directo `XARMAN` en el escritorio (sin consola, sin copiar comandos).

---

## Arquitectura

```mermaid
flowchart LR
    subgraph UI["Interfaz (React + TypeScript + Vite)"]
        HUD[HUD Canvas]
        CHAT[Consola / Chat]
        VOZ[Mic + TTS]
        MOD[Permisos / Ajustes / Auditoría]
    end

    subgraph CORE["Núcleo local (Node.js 20+, 127.0.0.1)"]
        HTTP[Servidor HTTP + SSE]
        AG[Agente: bucle de herramientas]
        PERM[Permisos + Auditoría]
        TOOLS[Herramientas del sistema]
        SEC[Secretos DPAPI]
        LLM[Cliente LLM compatible OpenAI]
    end

    subgraph EXT["Servicios externos"]
        OAI[OpenAI: chat + voz]
        OC[OpenCode Zen / OpenCode CLI]
    end

    UI -->|fetch + token de sesión / SSE| HTTP
    HTTP --> AG
    AG --> PERM --> TOOLS
    AG --> LLM
    HTTP --> SEC
    LLM --> OAI
    LLM --> OC
    TOOLS --> PC[(Tu PC: apps, archivos, PowerShell, pantalla)]
```

**Flujo de una orden**

1. El usuario escribe o dicta una orden (el audio se transcribe en el backend → texto).
2. El backend arma el prompt de sistema (identidad Xarman + fecha + memoria + instrucciones personalizadas) y llama al modelo con las herramientas disponibles.
3. Si el modelo pide una herramienta, el backend la clasifica por riesgo:
   - segura → se ejecuta;
   - confirmable/peligrosa → emite `permission-request` por SSE y espera la decisión del usuario en la UI (máx. 3 min);
   - denegada/expirada → se devuelve como resultado al modelo para que responda con naturalidad.
4. Cada ejecución se registra en `audit.jsonl`.
5. El resultado vuelve al modelo, que decide continuar con otra herramienta o responder.
6. La respuesta final se muestra en la consola y, si la voz está activa, se sintetiza y reproduce.

**Herramientas incluidas**

| Herramienta | Riesgo | Qué hace |
| --- | --- | --- |
| `get_system_info` | 🟢 safe | OS, CPU, RAM, discos, uptime y hora local reales. |
| `open_application` | 🟢 safe | Abre apps reales resolviendo rutas conocidas y accesos directos del menú Inicio (`OpenCode`, `notepad`, `chrome`, `brave`, `code`…). Si no existe, lo dice. |
| `list_open_windows` | 🟢 safe | Lista procesos con ventana visible (`proceso | título`). |
| `close_application` | 🟡 confirm | Cierra navegadores (`name='browser'`) o una app concreta; nunca cierra Xarman/node/procesos del sistema y avisa si Edge aloja la ventana de Xarman. |
| `open_url` | 🟢 safe | Abre una URL http/https en el navegador. |
| `play_music` | 🟢 safe | Busca una canción/artista/playlist en YouTube y reproduce el primer resultado con autoplay; si ya hay una ventana de YouTube abierta, cambia la canción en esa misma ventana (sin abrir otra ventana ni dejar dos canciones sonando). |
| `list_directory` | 🟢 safe | Lista una carpeta dentro del home. |
| `read_text_file` | 🟢 safe | Lee un archivo de texto (máx. 24 000 caracteres). |
| `search_files` | 🟢 safe | Búsqueda recursiva por nombre dentro del home. |
| `take_screenshot` | 🟢 safe | Captura la pantalla principal en `Imágenes/Xarman`. |
| `remember_fact` | 🟢 safe | Guarda un hecho duradero en la memoria. |
| `write_text_file` | 🟡 confirm | Crea/sobrescribe archivos dentro del home. |
| `delegate_to_opencode` | 🟡 confirm | Delega una tarea al CLI de OpenCode en un proyecto externo. |
| `self_modify` | 🟡 confirm | Modifica el código fuente de XARMAN con OpenCode CLI, verifica TypeScript y compila. |
| `restart_xarman` | 🟡 confirm | Reinicia XARMAN de forma ordenada tras unos segundos para aplicar cambios. |
| `set_bass_boost` | 🟢 safe | Activa, desactiva o alterna el modo bajo (Bass Boost) con Equalizer APO. |
| `run_powershell` | 🔴 danger | Ejecuta PowerShell con timeout y salida capturada. |

---

## Stack tecnológico

| Capa | Tecnología |
| --- | --- |
| Interfaz | React 18, TypeScript, Vite 6, `lucide-react`, Canvas 2D |
| Backend local | Node.js 20+, HTTP nativo, SSE, `fetch` |
| Ventana de escritorio | Microsoft Edge en modo app (`--app`), sin barra de direcciones |
| Secretos | Windows DPAPI (`System.Security.Cryptography.ProtectedData`, CurrentUser) |
| Voz | OpenAI Audio (opcional) · Whisper local (faster-whisper) · TTS neuronal Microsoft Edge (`edge-tts`) · Piper local · Windows SAPI |
| Modelos de chat | OpenAI, OpenCode Zen o endpoint compatible OpenAI |
| Pruebas | Prueba E2E con LLM simulado + verificación de herramientas |

---

## Inicio rápido (Windows)

**Requisitos:** Windows 10/11, [Node.js 20+](https://nodejs.org), Microsoft Edge, Python 3.10+ (para el dictado local con Whisper; `Instalar.bat` lo detecta e instala) y una API key de **OpenCode Go** o **OpenCode Zen** para el chat (una clave de OpenAI es opcional y solo mejora la voz).

1. Clona o descarga este repositorio.
2. Haz doble clic en **`Instalar.bat`**. Esto instala dependencias, compila la interfaz y el servidor, instala el dictado local (Whisper) si detecta Python, y crea el acceso directo **XARMAN** en tu escritorio.
3. Haz doble clic en el icono **XARMAN** del escritorio.
4. En **Ajustes**, pega tu API key y pulsa **Guardar** (se cifra con DPAPI).
5. Escribe una orden o **mantén pulsado el micrófono** (`Ctrl+Espacio` también alterna el dictado) y habla.

> La primera vez que uses el micrófono, Edge/Windows pedirá permiso; acéptalo una sola vez.
> El chat usa el proveedor que elijas (OpenCode Go, OpenCode Zen, OpenAI o custom). La **voz** usa OpenAI si tienes clave; si no, XARMAN dicta con **Whisper local** (faster-whisper, sin clave adicional) y habla con la voz local de Edge/Windows. El modo **manos libres** (botón de antena junto al micrófono) mantiene el micrófono abierto y detecta cuándo hablas; desactívalo si prefieres solo push-to-talk.

### Ejecución manual (desarrollo)

```powershell
npm install
npm run build        # compila interfaz (dist/) y servidor (server-dist/)
npm run start        # inicia el servidor y abre la ventana de Xarman
# o bien:
npm run desktop      # build + start en un solo paso
.\Xarman.bat         # modo consola con logs visibles
```

Variables de entorno opcionales: `XARMAN_PORT` (por defecto `4765`), `XARMAN_DATA_DIR` (por defecto `%APPDATA%\Xarman`), `XARMAN_NO_OPEN=1` (no abre la ventana).

> Al cerrar la ventana de Xarman, el núcleo local oculto se detiene automáticamente unos 20 segundos después (si no hay ninguna tarea en curso), por lo que no quedan procesos de fondo.

---

## Configuración

### Proveedores de chat

| Proveedor | URL base | Modelo por defecto | Notas |
| --- | --- | --- | --- |
| OpenAI | `https://api.openai.com/v1` | `gpt-4.1` | El modelo es editable; también aporta la voz. |
| OpenCode Go | `https://opencode.ai/inference/go/v1` | `deepseek-v4.1-flash` | Usa tu suscripción mensual OpenCode Go (misma clave `oc_sk_`); consume tu límite Go. |
| OpenCode Zen | `https://opencode.ai/zen/v1` | `deepseek-v4.1-flash-free` | Modelos gratuitos (con límite) y de pago con saldo de OpenCode; misma clave `oc_sk_`. |
| Custom | La que indiques | — | Cualquier API `/chat/completions` compatible con OpenAI. |

> **OpenCode Go vs Zen:** son dos puertas distintas de OpenCode. La suscripción mensual Go se usa en `https://opencode.ai/inference/go/v1` con modelos como `deepseek-v4.1-flash`, `kimi-k3`, `claude-haiku-5-5`…; Zen (`/zen/v1`) ofrece modelos gratuitos (con límite) y modelos de pago con saldo. XARMAN envía la cabecera `x-opencode-session` que Go exige para enrutar y cachear.

### Manos libres y activación (Ajustes → Manos libres y activación)

| Modo | Comportamiento |
| --- | --- |
| **Seguimiento** (recomendado) | Solo ejecuta si dices «Xarman» (al inicio o al final de la frase) o si estás dentro de la ventana de conversación posterior a una respuesta. En la ventana, el clasificador (`deepseek-v4.1-flash-fast` por defecto, sin herramientas) decide `SI` / `NO` / `DUDA`. Si es `DUDA`, pregunta «¿Te refieres a mí, señor?» y espera un «sí» o «no». |
| **Estricto** | Siempre exige la palabra de activación (salvo que XARMAN te haya preguntado «¿Sí, señor?» o «¿Te refieres a mí?»). |
| **Libre** | Todo lo escuchado se envía al agente (solo para pruebas). |

- Palabra de activación configurable (por defecto `Xarman`, con variantes que suele escribir Whisper como `Charman`/`Sarmán`).
- Ventana de conversación configurable (por defecto 25 s; se reinicia con cada respuesta).
- **Espera tras «Xarman»** configurable (por defecto 8 s): si solo dices el nombre o dejas una frase incompleta («necesito que…»), XARMAN espera en silencio sin hablar hasta que termines la orden; tampoco corta frases por pausas naturales (1,15 s de silencio antes de cerrar cada segmento).
- Las frases ignoradas se descartan localmente: no se envían a OpenCode ni se guardan en el historial.
- Pulsar el micrófono o `Ctrl+Espacio` implica intención directa y no exige palabra de activación.

### Modo guardián anti-tamper (Ajustes → Modo guardián)

- Activa **«Alarma si alguien mueve el mouse o toca el teclado del PC»** y pulsa Guardar ajustes. Mientras XARMAN esté abierto (aunque esté minimizado), un helper (`scripts/guardian.ps1`, hooks globales de ratón/teclado de bajo nivel) detecta **entradas físicas** y **ignora las inyectadas por XARMAN** (teclas multimedia, navegación automática de YouTube, etc.).
- Al detectar a alguien tocando el PC: se abre una **esfera roja gigante a pantalla completa** (`scripts/guardian-alarm.ps1` + `scripts/orb/XarmanAlarmOverlay.cs`, WPF siempre encima, cubre todos los monitores) que **no se puede minimizar ni cerrar desde el PC** (bloquea Win, Alt+F4, Alt+Tab, Ctrl+Esc, etc. y se reafirma cada 400 ms). La alarma es **silenciosa** (no reproduce voz, para no interrumpir la música): solo muestra el texto «¡Me estás tocando sin autorización!» bajo la esfera, se pone **rojo (estado ERROR)** el HUD del PC, el orbe flotante y el celular, y aparece el banner con el botón de autorización en el celular. La alarma queda activa hasta que el dueño la autorice desde el celular.
- **Autorización desde el celular**: con la alarma activa, el celular muestra un banner rojo con el botón **«Te autorizo»**; también funciona decir o escribir «te autorizo», «te autorizo a tocar el PC», «ya puedes salir» o «desactiva la alarma». XARMAN quita la pantalla roja, detiene la voz, responde «Autorización recibida, señor. Puede manipular el PC con calma.» y pausa el guardián 2 minutos. Mientras la alarma está activa, «activa el guardián» responde que ya está activo y pide autorización. La pantalla completa solo se bloquea si el control remoto está activo y hay un celular emparejado; al activar el guardián en Ajustes el control remoto se activa automáticamente, y si no hay celular emparejado la alarma solo pone rojo el HUD/orbe y habla.
- El botón **Probar alarma ahora** lanza la alarma manualmente aunque el modo guardián esté desactivado.
- **Pausa desde el celular**: si le dices o escribes desde el celular «voy a manipular el PC», «permiso para tocar el PC», «desactiva/pausa el guardián» o «no me suene la alarma», XARMAN responde «Entendido, señor. Pauso el guardián 2 minutos; puede manipular el PC con calma» y no suena aunque toques mouse/teclado durante esos 2 minutos; después se reactiva solo. Con «activa el guardián» / «reactiva la alarma» lo reactivas antes de tiempo (y si estaba desactivado en Ajustes, lo activa y guarda).
- Detalles técnicos: el helper escribe JSON por stdout con prefijo `@@XARMAN@@`; el backend (`server/src/guardian.ts`) escucha los eventos `tamper`, transmite `guardian-tamper` / `guardian-tamper-end` por SSE y lanza/cierra la ventana de alarma (solo texto en pantalla, sin reproducir voz para no interrumpir la música). Si el proceso de XARMAN desaparece, la ventana se cierra sola (comprueba el PID padre cada 2 s). El flag `XARMAN_GUARDIAN_NO_OVERLAY=1` desactiva la ventana para pruebas automatizadas sin bloquear el escritorio.
- El modo guardián no restringe herramientas por sí solo; es una alarma disuasoria/divertida.

### Micrófono (Ajustes → Voz → Micrófono)

- **Micrófono de entrada**: «Automático (predeterminado de Windows)» o uno concreto de la lista. XARMAN se reconecta automáticamente al conectar o desconectar un set de audio (p. ej. pasa al micrófono integrado de la laptop y vuelve al set cuando se reconecta), sin reiniciar la app. Si el id interno de Edge cambia entre sesiones, lo reencuentra por la etiqueta del dispositivo.
- **Probar micrófono**: muestra un medidor en vivo con nivel (dB), umbral de activación y la etiqueta del micrófono real que abrió Edge; sirve para comprobar cuál está escuchando antes de guardar.
- **Sensibilidad 1–10** (5 = equilibrada): ajusta el umbral del detector de voz. Súbela si te cuesta que XARMAN te escuche (voz suave o micrófono lejos); bájala si se activa con ventilador, TV o ruido de fondo. Con la huella de voz activa, las voces ajenas se siguen ignorando aunque el VAD las detecte.
- **Cancelar eco / Suprimir ruido / Volumen automático**: procesamiento de audio del navegador (activados por defecto).
- El micrófono manual (botón o `Ctrl+Espacio`) y el registro de huella de voz usan la misma configuración de micrófono.

### Control remoto desde el celular (Ajustes → Control remoto desde el celular)

- **Activar**: marca **«Activar control remoto en la red local (Wi-Fi de casa)»** y pulsa Guardar ajustes. XARMAN levanta dos servidores solo para la red local: `http://IP_DEL_PC:4766` (texto y botones, respaldo) y `https://IP_DEL_PC:4767` (con voz e instalable como app). El panel muestra el QR, el código de emparejamiento de 6 dígitos (vence en 30 min, se puede regenerar), los enlaces y la lista de celulares emparejados.
- **Preparar el Xiaomi/Android (una sola vez)**:
  1. En el celular abre en **Chrome** la URL del certificado que muestra Ajustes (`http://IP_DEL_PC:4766/remote/ca.crt`) o escanea el QR y pulsa **Descargar certificado**. Es una CA local de tu PC (`XARMAN Local CA`); no sale de tu red.
  2. Instálala en Ajustes → Seguridad y privacidad (o Contraseñas y seguridad) → Cifrado y credenciales → **Instalar un certificado → Certificado de CA**, y elige `XARMAN-Local-CA.crt`.
  3. Escanea el QR y pulsa **Abrir XARMAN seguro (HTTPS)** (o abre `https://IP_DEL_PC:4767/m` y escribe el código). El celular queda emparejado automáticamente con un token propio; opcionalmente en Chrome: menú ⋮ → **Agregar a pantalla de inicio**.
- **Qué incluye la app móvil**: la misma esfera animada (HUD en canvas) sincronizada con el estado del PC, botón **Hablar** (graba tu voz, la transcribe el Whisper local del PC y ejecuta la orden), campo de texto (admite el dictado del teclado de Android), botones de música con teclas multimedia globales (⏮ ⏯ ⏭, volumen, silencio), botón **Detener** tareas y respuestas de XARMAN en pantalla. Por defecto las respuestas a órdenes del celular se **escuchan en los altavoces del PC** (igual que si le hablaras allí) y la orden/respuesta también aparece en el chat del PC; en Ajustes → Control remoto puedes activar además la voz en el celular. El código de 6 dígitos solo se usa para emparejar; el certificado se instala una vez y el emparejamiento queda guardado aunque reinicies PC y celular.
- **Modo discreto en el celular (reunión)**: activado por defecto (Ajustes → Control remoto → «Modo discreto en el celular (reunión): hablar poco»). Las órdenes enviadas desde el celular reciben respuestas muy cortas (una frase, máximo ~10 palabras; para música/acciones simples solo «Listo»/«Sonando») y el PC no narra herramientas ni acuses («Ejecutando comando», «Buscando…»). Si mandas una frase entre comillas, solo se pronuncia la frase. Se puede desactivar si quieres respuestas detalladas desde el celular; cuando hablas directo al PC (con XARMAN en primer plano o por su micrófono) se mantiene el comportamiento normal.
- **Decir frases con la voz de Jorge**: desde el celular o el PC puedes pedir «diga 'baile doña hilda'», «repite …», «diga entre comillas …» o enviar solo el texto entre comillas (`'baile doña hilda'`). XARMAN pronuncia literalmente todo lo que esté entre comillas (simples, dobles, angulares, tipográficas o acentos graves) con la voz `es-MX-JorgeNeural` en los altavoces del PC, sin consultar al modelo ni ejecutar herramientas y sin decir nada más (ni «señor», ni acuses como «Entendido»): solo la frase. Si por alguna redacción la petición llega al modelo, el prompt también le exige responder únicamente con el texto a pronunciar. Si el dictado por voz omite las comillas también funciona con «diga baile doña hilda»; no secuestra otras órdenes como «pon la canción '…'» ni preguntas normales como «dime la hora» o «dime una frase».
- **Sin Bluetooth**: el control va por Wi-Fi/Tailscale; el perfil de audio Bluetooth queda libre para tu set. En HTTP (sin instalar el certificado) la PWA funciona en modo texto y botones; el micrófono del navegador exige HTTPS.
- **Seguridad**: el panel principal sigue escuchando solo en `127.0.0.1`; el servidor remoto solo expone la PWA y `/remote-api/*`, exige token de dispositivo (guardado cifrado como hash SHA-256) y las órdenes remotas no pasan por la huella de voz del PC (el celular ya está autenticado con su token). Puedes desemparejar un celular o regenerar el código desde Ajustes en cualquier momento. El certificado del servidor dura ~1 año y se regenera solo con la misma CA si cambia la IP del PC.
- **Firewall**: en la mayoría de equipos Windows ya existe permiso para `node.exe`; si el celular no conecta, en la tarjeta hay un botón **Permitir en Firewall de Windows** (pide administrador una vez y abre solo los puertos 4766/4767/4768 para la subred local).

### App Android nativa (XARMAN Remoto, opcional)

Además de la PWA instalable, el repositorio incluye una app Android mínima en `android/` (APK firmado `XARMAN-Remoto.apk`) que se sirve desde el PC en `http://IP_DEL_PC:4766/remote/xarman.apk` (o `/remote/app.apk`):

- Al abrirla busca el PC sola en la red local: primero por **UDP broadcast** al puerto `4768` (`XARMAN_DISCOVER_V1`) y, si la red bloquea el broadcast, prueba la subred `/24` del teléfono contra el puerto HTTPS `4767`.
- Guarda el token de emparejamiento dentro de la app (`SharedPreferences`) y abre la WebView con `https://IP:4767/m?remote_token=...`, así que **abre directo conectada aunque el PC cambie de IP** en la misma Wi-Fi. La primera vez pide el código de 6 dígitos una sola vez (o se empareja desde la WebView) y guarda el token vía `XarmanNative.saveToken`. El micrófono se concede por WebView y el certificado local se acepta solo para IPs privadas (`10.x`, `192.168.x`, `172.16-31.x`, `.local`).
- Muestra la misma esfera, botón Hablar, botones de música y respuestas habladas en el PC. No necesita instalar el certificado local en el sistema para funcionar (aunque si ya lo instalaste, también sirve).
- **Micrófono nativo (APK v1.2+)**: al tocar «Hablar», la app graba directamente con `AudioRecord` de Android (16 kHz mono WAV) mediante el puente `XarmanNative.startRecording/stopRecording/cancelRecording` y envía el audio a `/remote-api/transcribe`; no depende de `getUserMedia` de la WebView. El permiso `RECORD_AUDIO` se pide al tocar Hablar si aún no está concedido.
- Para compilar el APK o firmar actualizaciones: ver `android/README.md`. El APK se guarda en `%APPDATA%\Xarman\remote-app\XARMAN-Remoto.apk` (el keystore de firma en `%APPDATA%\Xarman\android-signing\`, fuera del repo).

### Identificación de voz (Ajustes → Voz)

- **Registrar mi voz**: graba 3 frases cortas (se muestran en pantalla; cada muestra dura entre ~1 y 8 s y se detiene sola). Se calcula tu huella promedia y se activa automáticamente «Obedecer solo a mi voz».
- **Probar identificación**: graba una frase y muestra el porcentaje de similitud con tu huella. Sirve para calibrar el deslizador de **similitud mínima** (55 % por defecto; más alto = más estricto).
- **Qué hace**: en manos libres, cada frase se transcribe y se verifica **en paralelo** contra tu huella (unos 30–100 ms). Si la voz no es la tuya, se ignora en silencio: no ejecuta órdenes, no interrumpe a XARMAN y no activa la ventana de seguimiento. Si la voz es la tuya, sigue el flujo normal (palabra de activación, ventana de conversación, interrupción).
- **Privacidad**: modelo ONNX CAM++ (`%APPDATA%\Xarman\models\speaker\campplus_zh_en.onnx`, se descarga una vez) ejecutado con `onnxruntime` en el entorno de voz local. La huella es un vector normalizado de 192 números en `voiceprint.json`; no se guarda ningún audio. Se puede borrar con el botón de papelera.
- El micrófono manual (botón o `Ctrl+Espacio`) no aplica el filtro de voz, para que siempre puedas dar una orden puntual aunque estés afónico o con ruido.

### OpenCode híbrido y automodificación (opcional)

Si instalas el CLI de OpenCode, Xarman puede delegarle tareas largas (crear una app, refactorizar un proyecto…) mediante `delegate_to_opencode`. El comando se configura en **Ajustes → Agente y seguridad**; si lo dejas como `opencode`, XARMAN también busca automáticamente el CLI de OpenCode Desktop (`%LOCALAPPDATA%\Programs\ai.opencode.desktop\opencode-cli.exe`).

**Automodificación (`self_modify`)**: pídele en lenguaje natural que cambie su propio comportamiento, por ejemplo «modifica tu código para que el orbe sea más grande» o «agrega un botón en Ajustes para…». XARMAN pasa una especificación completa al agente OpenCode CLI dentro de la carpeta del proyecto; el agente edita `src/`, `server/src/`, `scripts/`, `tests/` y `README.md`, ejecuta las pruebas y XARMAN verifica al final `npm run typecheck` y `npm run build`. No toca `%APPDATA%\Xarman`, claves ni secretos, y no hace commit/push. Si el cambio compila, XARMAN puede llamar a `restart_xarman` (por defecto espera 7 s, configurable entre 2 y 30 s): cierra la ventana actual y lanza una instancia nueva con el código actualizado. Respeta el modo de permisos: en **Autónomo** se ejecuta sin diálogo; en **Semi-autónomo** o **Preguntar siempre** pide confirmación antes de modificar el código. Requiere el CLI de OpenCode instalado (el de OpenCode Desktop sirve) y puede tardar varios minutos según el tamaño del cambio.

### Datos locales

Todo se guarda en `%APPDATA%\Xarman`:

| Archivo | Contenido |
| --- | --- |
| `settings.json` | Proveedor, modelo, voz, límite de pasos… (sin secretos). |
| `secrets.dat` | API keys cifradas con DPAPI (blobs base64; ilegibles para otros usuarios). |
| `memory.json` | Hechos recordados sobre el usuario. |
| `history.json` | Últimos turnos de conversación para continuar el contexto. |
| `audit.jsonl` | Registro de auditoría de cada herramienta ejecutada. |
| `voiceprint.json` | Huella de voz del dueño (vector normalizado de 192 números; sin audio). |
| `models\speaker\campplus_zh_en.onnx` | Modelo local de identificación de voz (27 MB, solo se descarga al registrar). |
| `remote-devices.json` | Celulares emparejados para control remoto (hash del token, nombre y fechas; sin tokens en claro). |
| `remote-tls\` | CA local y certificado del servidor HTTPS del control remoto (`ca-cert.pem`, `server-cert.pem`, claves). |

---

## Seguridad

- **Claves**: cifradas con DPAPI, nunca devueltas por la API, nunca escritas en el repo (`.gitignore` cubre `.env`, `secrets.json`, etc.).
- **IPC local**: el servidor escucha solo en `127.0.0.1`; cada arranque genera un token aleatorio de 48 hex inyectado en `index.html` con CSP y exigido en todas las rutas `/api/*` (cabecera `X-Xarman-Token` o query en SSE). Sin CORS, por lo que páginas web externas no pueden invocar la API.
- **Control remoto (LAN)**: servidor aparte en los puertos 4766/4767 con su propia autenticación por dispositivo (token aleatorio de 48 hex; en disco solo el hash SHA-256), emparejamiento por código temporal de 6 dígitos, CSP y `Referrer-Policy: no-referrer`, sin exponer rutas administrativas del PC. HTTPS usa una CA local generada en el equipo (`remote-tls/`); no se abre nada a internet ni se usa Funnel. Desactivarlo en Ajustes cierra ambos puertos inmediatamente.
- **CSP**: `default-src 'self'`, scripts con nonce por sesión, sin contenido remoto.
- **Sandbox**: las herramientas de archivos resuelven rutas con `realpath` y rechazan todo lo que quede fuera de la carpeta del usuario, incluyendo `..` y rutas absolutas.
- **Permisos y autonomía**: modo `Autónomo` (por defecto) ejecuta sin diálogos, pero aplica un bloqueo de comandos catastróficos en PowerShell, mantiene el sandbox de archivos y protege procesos del sistema/XARMAN. Los modos `Semi-autónomo` y `Preguntar siempre` conservan confirmación en UI con timeout de 3 minutos y opción "permitir siempre" por sesión.
- **Auditoría**: cada ejecución guarda fecha, herramienta, argumentos, riesgo, decisión, duración y resultado.
- **Anti-inyección**: el prompt indica al modelo tratar contenidos de archivos/salidas como datos, no como instrucciones, y nunca revelar secretos.

¿Encontraste un problema de seguridad? Consulta [SECURITY.md](SECURITY.md).

---

## Pruebas

```powershell
npm run typecheck     # TypeScript estricto (frontend + backend)
npm run build         # compilación de producción
npm run test:tools    # verifica herramientas locales reales (sandbox, PowerShell, captura…)
npm run test:say      # verifica la detección de «diga 'texto'» / texto entre comillas
npm run test:e2e      # E2E con LLM simulado: SSE, permisos, DPAPI, auditoría y persistencia
```

`test:e2e` no consume APIs reales: levanta un LLM simulado local y el servidor real de Xarman en puertos alternativos (`4899` y `4798`), por lo que requiere que estén libres y `npm run build:server` ejecutado antes.

---

## Estructura del repositorio

```text
XARMAN IA/
├── src/                      # Interfaz React + TypeScript
│   ├── App.tsx               # Orquestador de la UI (chat, voz, SSE, permisos)
│   ├── components/
│   │   ├── HudCanvas.tsx     # Núcleo animado en canvas
│   │   ├── SettingsModal.tsx # Ajustes / Auditoría / Memoria
│   │   └── PermissionModal.tsx
│   ├── lib/                  # API tipada, audio, tipos
│   └── styles.css            # Diseño visual (glassmorphism + HUD)
├── server/src/               # Backend Node.js + TypeScript
│   ├── index.ts              # HTTP, SSE, estáticos, CSP, apertura de ventana
│   ├── agent.ts              # Prompt Xarman + bucle de herramientas
│   ├── tools.ts              # Herramientas reales + sandbox
│   ├── llm.ts                # Proveedores compatibles OpenAI
│   ├── voice.ts              # STT/TTS (OpenAI)
│   ├── state.ts              # Ajustes, memoria, historial, auditoría, DPAPI
│   └── events.ts             # Bus SSE + solicitudes de permiso
├── tests/                    # Pruebas E2E y de herramientas
├── scripts/                  # Instalador de acceso directo y arranque
├── assets/                   # Iconos de la app
├── docs/                     # Arquitectura y hoja de ruta
├── Xarman.vbs / Xarman.bat   # Lanzadores de un clic / consola
├── Instalar.bat              # Instalación inicial (una sola vez)
└── package.json
```

Más detalle en [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) y [docs/ROADMAP.md](docs/ROADMAP.md).

---

## Nota sobre el runtime (Smart App Control)

En el equipo donde se desarrolló, **Smart App Control** de Windows bloquea la ejecución de binarios compilados localmente sin firma (Rust/Tauri, Electron, etc.). Por eso el runtime elegido es **Node.js + ventana Edge en modo app**: no requiere compilar binarios nativos, funciona con las políticas de seguridad activas y mantiene la experiencia de app de escritorio con un solo clic. Si más adelante se quiere distribuir como instalador independiente, la interfaz y el backend pueden empaquetarse con Tauri (o Electron) y firmarse; el código ya está separado en capas para ello.

---

## Hoja de ruta

- [ ] Palabra de activación **"Hey Xarman"** + conversación manos libres con VAD y *barge-in*.
- [ ] Voz en tiempo real (OpenAI Realtime / Gemini Live) como alternativa al par STT→texto→TTS.
- [ ] Más herramientas: navegador con Playwright, música, correo, calendario, visión de pantalla con modelos multimodales, clima.
- [ ] Memoria semántica con SQLite + embeddings y resumen automático de sesiones.
- [ ] Empaquetado e instalador firmado (Tauri/NSIS) + inicio automático con Windows desde Ajustes.
- [ ] Integración nativa con el servidor de OpenCode (sesiones, eventos y permisos) y MCP.

---

## Créditos y licencia

Desarrollado por **Wilson Andres Mozo** · Licencia [MIT](LICENSE).
