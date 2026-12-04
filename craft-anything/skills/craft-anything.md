---
name: Craft Anything
description: Instala y usa el motor Craft Anything (CLI y MCP) desde AntiGem en Android para estudiar sitios, apps y juegos y reconstruir una versión propia.
---

# Craft Anything desde AntiGem

Craft Anything estudia cómo funciona un objetivo (un sitio web, una app de escritorio, un APK, un
juego) y permite que un agente de código construya y compare una versión propia. El motor es un
programa Rust con CLI y servidor MCP.

## Cuándo usar esta skill

- El usuario quiere **inspeccionar** un archivo, APK, binario, sitio o proyecto y saber cómo está
  hecho.
- El usuario quiere **reconstruir** una web, app o juego («hazme una versión de esto»).
- El usuario pide usar Craft Anything, `craft-anything-cli`, su MCP o sus proyectos.

## Estado de este plugin

Plugin 1.1.1: trae cinco herramientas (`ca_status`, `ca_tools`, `ca_call`, `ca_projects`,
`ca_help`), el instalador del CLI, el puente HTTP y el autoarranque. El worker del plugin no puede
lanzar procesos: el puente lo arranca el sistema (terminal o tarea de Android), no el plugin.

## 1. Comprobar el entorno

En la terminal de AntiGem:

```sh
uname -m                      # debe ser aarch64
command -v glibc-runner       # obligatorio para el binario Linux
command -v node               # el puente MCP lo usa
```

Si falta `glibc-runner`:

```sh
pkg install -y glibc-repo
pkg update -y
DEBIAN_FRONTEND=noninteractive apt-get -y \
  -o Dpkg::Options::=--force-confold \
  -o Dpkg::Options::=--force-confdef install glibc-runner
```

## 2. Instalar el CLI

El CLI oficial se distribuye como `craft-anything-<versión>-linux-aarch64.tar.gz`. El plugin
incluye un instalador que descarga el release, verifica su SHA-256 y crea el comando:

```sh
bash ~/extensions/craft-anything/scripts/install.sh
```

Si la carpeta del plugin está en otro sitio, localízala antes (por ejemplo
`~/extensions/craft-anything`) y ejecuta desde ahí. Opciones útiles:

```sh
bash .../scripts/install.sh --dry-run          # comprobar sin instalar
bash .../scripts/install.sh --version 0.6.1    # fijar versión
bash .../scripts/install.sh --force            # reinstalar
bash .../scripts/install.sh --archive archivo.tar.gz --sums SHA256SUMS.txt
```

La última opción sirve si ya tienes el release descargado o la red es inestable: el instalador
verifica igualmente el SHA-256. Si la descarga se corta, reintenta y reanuda. Al terminar instala
también el autoarranque del puente (`--no-autostart` lo omite).

Queda en:

```sh
CA_BIN="$HOME/.local/share/craft-anything/0.6.1/bin/craft-anything-cli"
```

Comprueba que responde:

```sh
craft-anything-cli --version
```

Si el comando no está en el `PATH`, usa la ruta completa o añade `~/.local/bin`. No descargues
binarios a ciegas ni los ejecutes sin verificar el SHA-256. El binario pesa ~64 MB.

## 3. Arrancar el puente

El plugin habla por HTTP con un puente local que mantiene vivo `craft-anything-cli mcp`. El
instalador deja el comando `craft-anything-bridge` y el autoarranque listo:

```sh
craft-anything-bridge status     # ¿está vivo?
craft-anything-bridge ensure     # arráncalo solo si hace falta
craft-anything-bridge start      # en segundo plano, sobrevive al cierre de la terminal
craft-anything-bridge restart
craft-anything-bridge logs
```

- Escucha en `127.0.0.1:8787` y exige el token de `~/.config/craft-anything/bridge.json` (0600).
- La primera vez crea el token; no lo muestres ni lo pegues en resultados.
- Modo normal: 108 herramientas visibles, sin leer dentro del objetivo.
- `--deep`: 323 herramientas y acceso al interior del objetivo. **Pídelo al usuario antes.**
  Ejemplo: `craft-anything-bridge restart --deep`.
- `--project /ruta/proyecto` fija un proyecto; `--port` cambia el puerto.
- Si el CLI muere, el puente lo reinicia solo.

### 3.1 Autoarranque

`bash ~/extensions/craft-anything/scripts/autostart.sh install` (lo hace también el instalador
del CLI) configura:

- `~/.local/bin/craft-anything-bridge` y `~/.config/craft-anything/bridge.env`.
- Un bloque marcado en `~/.bashrc` y `~/.profile`: cada terminal interactiva comprueba el puente
  sin bloquearse.
- `~/.termux/boot/10-craft-anything.sh` si existe `~/.termux` (solo se ejecuta en entornos con
  scripts de arranque de Termux).
- Tarea persistente de Android: cada 15 min, sobrevive reinicios y usa la app `ai.antigem.api`
  (JobScheduler). El instalador la registra sola; `--no-boot-job` lo evita. Se gestiona con
  `autostart.sh job-install` y `job-remove`. No hace falta cambiar Ajustes → Termux Support.
  Android puede retrasarla por ahorro de batería; abrir una terminal arranca el puente al instante.

Comprueba con `autostart.sh status`. Para quitarlo: `autostart.sh uninstall` (no borra el CLI, el
token ni los proyectos).

La herramienta `ca_help` y `ca_status` recuerdan estos pasos. Si el puente no está vivo,
`ca_status` lo dice, muestra el estado del autoarranque y `ca_tools`/`ca_call` fallan con la orden
de arranque.

## 4. Herramientas del plugin

| Herramienta | Uso |
| --- | --- |
| `ca_status` | Puente, CLI, versión del motor y reinicios. Úsala primero. |
| `ca_tools` | Busca y pagina el catálogo (`query`, `toolset`, `limit`, `offset`, `schema`). |
| `ca_call` | Ejecuta una herramienta del motor por nombre exacto con argumentos JSON. |
| `ca_projects` | Lista carpetas con `craft.json` y resume su estado. |
| `ca_help` | Pasos mínimos cuando falta algo. |

Flujo típico:

1. `ca_status`.
2. `ca_tools { "query": "android" }` para descubrir nombres exactos.
3. `ca_call { "tool": "list_toolsets", "arguments": {} }` o la herramienta elegida.
4. Para operaciones largas, `ca_call` acepta `timeoutMs` (máximo 170 s). El host corta a los 180 s:
   si el motor necesita más, usa el CLI directamente y explica por qué.
5. En modo normal no se puede leer dentro del objetivo. No cambies a `--deep` ni uses
   `--allow-run` sin permiso explícito.

## 5. CLI manual (alternativa)

El wrapper ya llama a `glibc-runner`:

```sh
craft-anything-cli doctor
craft-anything-cli commands
craft-anything-cli mcp --help
```

En AntiGem, `~/.local/bin` ya está en el `PATH`. Si no lo estuviera, usa la ruta completa
`~/.local/bin/craft-anything-cli` o ejecuta `glibc-runner "$CA_BIN" ...`.

Reglas:

- Ejecuta **primero** `doctor` y explica qué falta; muchas herramientas son opcionales.
- El servidor MCP del CLI es **stdio**, no HTTP: no intentes abrirlo con `curl`.
- Las herramientas que ejecutan código, cambian un dispositivo o requieren consentimiento deben
  pedir aprobación al usuario.
- En modo Clean room el motor rechaza leer el interior del objetivo. No cambies a Deep sin permiso.

## 6. Flujo de trabajo recomendado

1. **Preguntar el objetivo:** ruta absoluta, URL o «sin objetivo» para crear desde cero.
2. **Comprobar:** `ca_status`, versión del CLI y herramientas disponibles.
3. **Estudiar:** abrir el objetivo y pedir un resumen antes del detalle.
4. **Construir:** solo si el usuario lo pide; un rebuild lanza un agente de código y consume tiempo.
5. **Verificar:** comparar el resultado con el original y citar la evidencia.
6. **Cerrar:** resumir qué se hizo, qué falta y dónde quedó el proyecto.

## 7. Rutas y proyectos

- Proyectos por defecto: `~/Documents/Craft Anything` (cambiable en el motor).
- Cada proyecto contiene `craft.json`, `capture/`, `app/`, `checks/`, `investigation.cany/` e
  `inbox/`.
- No borres ni reescribas esos archivos: son el estado del motor.
- En Android, los proyectos pueden vivir en `~/...` o en `/sdcard/...`; usa rutas absolutas.

## 8. Qué no hacer

- No reimplementes el motor en JavaScript ni simules sus herramientas.
- No publiques claves, tokens del puente ni rutas privadas.
- No ejecutes herramientas destructivas ni instales engines sin permiso.
- No prometas que funcionan las partes de escritorio (ventanas, navegador Chromium, Ghidra GUI) si
  el entorno del teléfono no las tiene.
