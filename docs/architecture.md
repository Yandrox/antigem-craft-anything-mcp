# Arquitectura

## Restricciones verificadas

1. **Android/aarch64 sin glibc.** El release oficial trae un binario Linux aarch64 que solo enlaza
   `libc.so.6`, `libm.so.6`, `libgcc_s.so.1` y `ld-linux-aarch64.so.1`. Con `glibc-runner` arranca:
   `craft-anything-cli 0.6.1`.
2. **El worker de un plugin AntiGem no lanza procesos.** El entorno del worker ofrece `fetch`,
   archivos (`chrome.antigem`), almacenamiento y APIs de navegador, pero no `child_process`,
   `require` ni servidores TCP. Por eso el plugin no puede ejecutar el CLI por sí mismo.
3. **El MCP de Craft Anything es stdio.** `craft-anything-cli mcp` habla JSON-RPC por entrada/salida
   estándar, delimitado por líneas. AntiGem configura servidores MCP por URL HTTP.
4. **Consecuencia:** hace falta un proceso puente fuera del plugin. Se ejecuta en la terminal de
   AntiGem (Node ya está disponible) y escucha solo en loopback. Como AntiGem no ofrece un gancho
   de arranque para plugins, el autoarranque se instala en el entorno: comandos de shell y una
   tarea persistente de Android mediante la app `ai.antigem.api`.

## Componentes

### `craft-anything/scripts/install.sh` (hecho)

- Detecta arquitectura aarch64 y `glibc-runner`; si falta, imprime los comandos exactos.
- Descarga el release oficial fijado por versión y verifica SHA-256 contra `SHA256SUMS.txt`.
- Usa HTTP/1.1 y reintenta con reanudación (`curl -C -`) para redes móviles inestables; también
  acepta `--archive`/`--sums` si el archivo ya está descargado.
- Extrae en `~/.local/share/craft-anything/<versión>/` y crea el wrapper
  `~/.local/bin/craft-anything-cli` con shebang `#!/system/bin/sh` y rutas absolutas a
  `glibc-runner` y al CLI, para que funcione incluso sin `PATH`.
- Es idempotente (`--force` para reinstalar), admite `--archive`/`--sums` para pruebas sin red y
  `--dry-run`. No instala engines opcionales. Al terminar ejecuta `scripts/autostart.sh install`
  (se puede omitir con `--no-autostart`).
- Verificado en el teléfono: instalación desde el archivo oficial cacheado, SHA-256 correcto,
  wrapper operativo con entorno vacío, idempotencia y rechazo de un checksum alterado sin dejar
  archivos. La descarga remota completa no se pudo cerrar en la red de prueba (cortes de GitHub a
  ~10 KB/s); el instalador reintenta y reanuda, y la ruta `--archive` quedó verificada de extremo a
  extremo.

### `craft-anything/bridge/server.mjs` (hecho)

Servidor HTTP local sin dependencias npm. Viaja dentro de la carpeta del plugin porque AntiGem solo
descarga esa carpeta.

- `GET /health`: público y básico (¿puente vivo?, ¿CLI existe?, ¿hijo listo?); con token añade ruta
  del CLI, PID y últimas líneas de error.
- `GET /tools`: catálogo con `q`, `toolset`, `limit`, `offset`, `schema` y `refresh`.
- `POST /call`: atajo `{tool, arguments, timeoutMs}` para el plugin, devuelve `{ok, text, result}`.
- `POST /mcp`: JSON-RPC 2.0 de MCP (`initialize`, `ping`, `tools/list`, `tools/call`); el resto se
  reenvía al hijo.
- Token aleatorio de 32 bytes en `~/.config/craft-anything/bridge.json`, archivo `0600` y
  comparación en tiempo constante; obligatorio en todo salvo `/health`.
- Un solo hijo MCP persistente con `--all-tools`. Si muere, se reinicia con espera exponencial y un
  límite de 5 fallos consecutivos; el contador total de reinicios se conserva para diagnóstico.
- Modo normal (Clean room): 108 herramientas. `--deep`: 323. `--restricted`, `--allow-run`,
  `--allow-web` y `--allow-capture` se pasan al motor.
- CORS abierto para el worker del plugin; cuerpo máximo 8 MB; tiempo máximo por herramienta 10 min.
- Sin acceso a la red exterior; escucha en `127.0.0.1`.
- Verificado con dos suites: `smoke.mjs` (9 pruebas en modo normal y 9 en profundo) y `restart.mjs`
  (mata el CLI con SIGKILL, comprueba PID nuevo y una llamada posterior).

### Plugin `craft-anything/` (hecho)

Cinco herramientas deliberadamente pocas y estables, implementadas en `worker.js`:

| Herramienta | Para qué |
| --- | --- |
| `ca_status` | Puente, CLI, versión del motor y reinicios. |
| `ca_tools` | Catálogo con `query`, `toolset`, `limit`, `offset`, `schema` y `refresh`. |
| `ca_call` | Cualquier herramienta por nombre con argumentos JSON y timeout. |
| `ca_projects` | Carpetas con `craft.json` y resumen, sin abrir el motor. |
| `ca_help` | Pasos mínimos cuando falta algo. |

Detalles de implementación:

- Manifest con permiso `antigemFiles` y `host_permissions` para `127.0.0.1`/`localhost`.
- El token y el puerto se leen de `~/.config/craft-anything/bridge.json` en cada llamada; el token
  nunca se devuelve ni se registra.
- El puente escribe `port` y `pid` en ese archivo al arrancar, para que el plugin no dependa de un
  puerto fijo. `ca_status`/`ca_call`/`ca_tools` aceptan `port` como override.
- `ca_call` limita el timeout a 170 s porque el host corta los mensajes MCP a los 180 s.
- `chrome.antigem.stat` solo garantiza `isFile`; una carpeta se detecta con `isFile === false`
  (documentado aquí para no repetir el fallo).
- La skill sigue siendo la fuente de verdad del flujo; las herramientas solo evitan que el agente
  tenga que construir comandos para cada llamada.

Verificado en el teléfono vía el MCP del plugin: `ca_status`, `ca_tools`, `ca_call`,
`ca_projects` (home y `/sdcard`) y `ca_help`, más los caminos de puente caído, configuración
ausente y herramienta inexistente.

### `craft-anything/scripts/bridge.sh` y `scripts/autostart.sh` (hecho)

- `bridge.sh` gestiona el ciclo de vida (`start`, `stop`, `restart`, `status`, `ensure`, `logs`)
  con `setsid`/`nohup`, espera de salud, PID verificado en `/proc` y un cerrojo por directorio
  (compatible con el `sh` de Android, que no hereda descriptores a `flock`).
- `autostart.sh install` copia el comando a `~/.local/bin`, guarda la ruta real de `server.mjs` en
  `~/.config/craft-anything/bridge.env` y añade un bloque marcado e idempotente a `~/.bashrc` y
  `~/.profile`. El gancho llama a `ensure` en segundo plano: si el puente ya responde, no hace nada.
- `~/.termux/boot/10-craft-anything.sh` se crea si existe `~/.termux`; solo se ejecuta en entornos
  que respetan los scripts de arranque de Termux, así que no se presenta como garantía.
- `install` registra una tarea JobScheduler persistente (cada 15 min) en la app `ai.antigem.api`.
  Si `termux-job-scheduler` no está disponible con el proveedor integrado, el script llama al
  receptor de la app con `termux-api-broadcast`; es el mismo mecanismo que usa Termux:API, así que
  no hace falta cambiar Ajustes. La tarea se verifica con la lista de trabajos pendientes y con una
  ejecución manual del script; `job-remove` la cancela.
- Verificado con `HOME` aislado y una shell interactiva limpia (`bash -ic`): el gancho arrancó el
  puente en el puerto de prueba, `stop` lo paró y `uninstall` retiró los bloques sin tocar el resto
  del archivo. Instalar dos veces no duplica los bloques.
- Verificado en el teléfono: la tarea 8787 aparece como `persisted` en JobScheduler, su script
  arranca el puente tras `stop` y `job-remove` la cancela.

### Empaquetado y publicación (hecho)

- Versión 1.1.1 en `craft-anything/manifest.json` y `antigem-plugins.json`.
- El ZIP se genera desde la carpeta `craft-anything/` y se instala/actualiza con el MCP de
  desarrollo de AntiGem (`webview_extension_install`).
- La 1.1.1 se probó instalada: 5 herramientas visibles, skill servida, puente en `8787`, llamada
  real al motor, autoarranque desde una shell interactiva y proyectos en home y `/sdcard`.
- El puente sube a `1.1.1` y escribe `port`/`pid` en `bridge.json`; el token sigue siendo `0600`.

## Seguridad

- El puente escucha solo en `127.0.0.1` y exige token.
- El token nunca se muestra en la skill ni en los resultados.
- Las herramientas con consentimiento del motor siguen pidiendo aprobación; el plugin no la salta.
- No se redistribuyen binarios de Craft Anything: se descargan de su release oficial.
- Craft Anything es MIT OR Apache-2.0; este repositorio es MIT y mantiene sus propios avisos.

## Lo que no se puede hacer en el teléfono

- La app de escritorio (egui) y sus ventanas.
- Las herramientas que necesitan un Chromium de escritorio, Ghidra GUI o un depurador no instalado.
- Compilar el motor desde fuente (Rust 1.97+) como parte del plugin.

La skill debe decirlo con claridad y comprobar `doctor` antes de prometer una función.
