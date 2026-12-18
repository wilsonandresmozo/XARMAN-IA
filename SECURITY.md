# Política de seguridad — XARMAN

Xarman ejecuta acciones reales en tu PC, por lo que la seguridad es parte central del diseño.

## Cómo proteger tus claves

- Las API keys se guardan **cifradas con DPAPI de Windows** (`CurrentUser`) en `%APPDATA%\Xarman\secrets.dat`.
- La UI nunca recibe la clave guardada: solo un estado booleano (`Guardada` / `No configurada`).
- Nunca escribas claves en `settings.json`, en el código, en capturas de pantalla ni en issues.
- Si una clave se filtra (por ejemplo, en un commit o chat), **revócala y genera una nueva** en el panel del proveedor.
- El repositorio ignora `.env`, `secrets.json`, `api_keys.json`, `*.key`, `*.pem` y `*.log`.

## Modelo de permisos

| Nivel | Ejemplos | Comportamiento |
| --- | --- | --- |
| `safe` | `get_system_info`, `list_directory`, `read_text_file`, `take_screenshot`, `remember_fact`, `open_application`, `open_url` | Se ejecuta sin interrumpir. |
| `confirm` | `write_text_file`, `delegate_to_opencode` | Muestra un diálogo con los argumentos; permite una vez, siempre (solo esta sesión) o denegar. |
| `danger` | `run_powershell` | **Siempre** pide confirmación individual; no existe "permitir siempre". |

- Si el usuario no responde en 3 minutos, la acción se cancela (`timeout`).
- Las decisiones y resultados quedan en `%APPDATA%\Xarman\audit.jsonl`.
- Las herramientas `danger` no se recuerdan y el agente recibe la denegación como resultado para responder con naturalidad.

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
