# Política de seguridad — XARMAN

Xarman ejecuta acciones reales en tu PC, por lo que la seguridad es parte central del diseño.

## Cómo proteger tus claves

- Las API keys se guardan **cifradas con DPAPI de Windows** (`CurrentUser`) en `%APPDATA%\Xarman\secrets.dat`.
- La UI nunca recibe la clave guardada: solo un estado booleano (`Guardada` / `No configurada`).
- Nunca escribas claves en `settings.json`, en el código, en capturas de pantalla ni en issues.
- Si una clave se filtra (por ejemplo, en un commit o chat), **revócala y genera una nueva** en el panel del proveedor.
- El repositorio ignora `.env`, `secrets.json`, `api_keys.json`, `*.key`, `*.pem` y `*.log`.

## Modelo de permisos y autonomía

Cada herramienta tiene un nivel de riesgo (`safe`, `confirm`, `danger`) y el usuario elige la política en **Ajustes → Agente y seguridad**:

| Política | Comportamiento |
| --- | --- |
| `autonomous` (por defecto) | Todo se ejecuta sin preguntar, incluido PowerShell, para que XARMAN trabaje aunque el usuario no esté frente al PC. Se aplica el **bloqueo de comandos catastróficos** (formatear discos, `diskpart`, `clear-disk`, borrar `Windows`/`Program Files`/raíz/`Users`, `reg delete HKLM/HKCR`, desactivar Defender/firewall, `bcdedit`, `vssadmin delete`) y se registra cada acción en la auditoría. |
| `auto_sensitive` | `confirm` se ejecuta sin preguntar; PowerShell (`danger`) pide confirmación en la UI. |
| `ask` | Toda acción `confirm`/`danger` pide confirmación en la UI (una vez, siempre por sesión para `confirm`, o denegar). |

- En los modos con confirmación, si el usuario no responde en 3 minutos la acción se cancela (`timeout`).
- En modo autónomo las herramientas siguen limitadas por el sandbox de archivos (solo `%USERPROFILE%`), la lista de procesos protegidos en `close_application` (no cierra `explorer`, `node`, XARMAN, etc.) y el guard de PowerShell; las claves nunca son accesibles para el modelo.
- Las decisiones y resultados quedan en `%APPDATA%\Xarman\audit.jsonl` con `decision: "autonomous"` cuando se ejecutó por política.

- Si el usuario no responde en 3 minutos, la acción se cancela (`timeout`).
- Las decisiones y resultados quedan en `%APPDATA%\Xarman\audit.jsonl`.
- En `ask`/`auto_sensitive`, las herramientas `danger` no se recuerdan y el agente recibe la denegación como resultado para responder con naturalidad.
- Advertencia: en `autonomous` no hay humano aprobando; cualquier persona con acceso al micrófono/chat/PC podría ejecutar acciones sensibles. Usa `ask` o `auto_sensitive` si el equipo es compartido.

## Aislamiento del sistema

- Las herramientas de archivos (`list_directory`, `read_text_file`, `search_files`, `write_text_file`) resuelven las rutas con `fs.realpathSync` y comprueban que el destino quede dentro de la carpeta del usuario (`%USERPROFILE%`). Se rechazan `..`, rutas absolutas externas y enlaces que escapen del home.
- `open_application` y `open_url` validan y rechazan metacaracteres de shell; las URLs deben ser `http(s)`.
- `run_powershell` se ejecuta con `-NoProfile -NonInteractive`, `cwd` dentro del home, salida limitada y timeout máximo de 120 s.
- Cada petición del agente tiene un límite de pasos configurable (1–25) y las herramientas tienen timeouts propios.

## Seguridad de la API local

- El servidor escucha únicamente en `127.0.0.1` (no accesible desde la red).
- En cada arranque se genera un token aleatorio de 24 bytes (48 caracteres hex). Se inyecta en `index.html` mediante un `<script nonce>` y se exige en todas las rutas `/api/*`.
- La página se sirve con CSP estricta (`default-src 'self'`, scripts con nonce, sin contenido remoto) y cabeceras `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`.
- No se envían cabeceras CORS: una web externa no puede leer respuestas ni invocar la API con el token.
- Las peticiones `POST`/`DELETE` usan `application/json` (preflight bloqueado sin CORS) y cuerpos con límite de tamaño.

## Defensa contra inyección de prompts

- El prompt de sistema indica al modelo que trate contenidos de archivos, páginas o salidas de herramientas como **datos**, nunca como instrucciones.
- El modelo no puede saltarse el sistema de permisos: la autorización es determinista en el backend, no depende de lo que diga el modelo.
- Las herramientas no permiten leer ni escribir las claves almacenadas (`secrets.dat` está fuera del alcance de las herramientas de archivos solo si el usuario lo pide explícitamente; el modelo no tiene una herramienta para leer secretos y el prompt se lo prohíbe).

## Reportar una vulnerabilidad

Si encuentras un problema de seguridad, evita abrir un issue público con detalles explotables. Contacta al autor (**Wilson Andres Mozo**) por GitHub o correo y describe los pasos de reproducción.
