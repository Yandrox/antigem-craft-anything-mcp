# AntiGem × Craft Anything

**Español** · [English](README.en.md)

Repositorio de plugins para usar [Craft Anything](https://github.com/storytold/craft-anything)
directamente desde [AntiGem](https://antigem.ai): instalar el motor en el teléfono, arrancar su
servidor MCP y exponer sus herramientas al agente con una skill que explica el flujo completo.

> **Estado:** 1.1.1 — plugin con cinco herramientas MCP, instalador verificado, puente HTTP local
> con token, autoarranque del puente y skill en español. Ver [hoja de ruta](#hoja-de-ruta) y
> [cambios](CHANGELOG.md).

## Qué es esto

Craft Anything es un motor en Rust que estudia cómo funciona un sitio web, una app o un juego y
permite reconstruir una versión propia. Su CLI incluye un servidor MCP con 108 herramientas en
modo Clean room y 323 en modo profundo (`craft-anything-cli mcp`).

AntiGem ejecuta plugins en un worker JavaScript sin acceso a procesos del sistema. Por eso este
repositorio combina tres piezas:

| Pieza | Función |
| --- | --- |
| `glibc-runner` + CLI de Craft Anything | Ejecuta el motor oficial en el teléfono (aarch64). |
| Puente MCP (`bridge/`) | Convierte el MCP por stdio del CLI en un endpoint HTTP local que AntiGem puede consumir. |
| Autoarranque (`scripts/`) | Arranca y vigila el puente sin depender de que el agente lo lance a mano. |
| Plugin `craft-anything/` | Declara las herramientas MCP y la skill que enseña al agente a usarlas. |

```
Agente AntiGem
   │  MCP (HTTP local)
   ▼
Plugin craft-anything  ──►  Puente Node (127.0.0.1:8787)
                                  │  stdio JSON-RPC
                                  ▼
                        craft-anything-cli mcp
                                  │
                                  ▼
                        glibc-runner + motor Rust
```

## Requisitos

- AntiGem en Android **arm64** (aarch64).
- Terminal de AntiGem con `glibc-runner` (paquete del repo glibc de Termux).
- Node.js (ya viene con AntiGem).
- `curl` o `wget`, `sha256sum` y `tar` (vienen con la terminal de AntiGem).
- Espacio libre: ~150 MB para el CLI y sus librerías.
- Opcional: `adb`, `rizin`, Java/JADX/Apktool, Frida, Ghidra… según las herramientas que quieras.

## Instalación

1. Añade este repositorio en **Ajustes → Plugins personalizados de AntiGem → Repositorios**:
   `TU_USUARIO/antigem-craft-anything-mcp`.
2. Instala el plugin **Craft Anything**.
3. En la terminal de AntiGem, instala el motor:

   ```sh
   bash ~/extensions/craft-anything/scripts/install.sh
   ```

   El instalador descarga el release oficial aarch64 (~64 MB), verifica su SHA-256, lo extrae en
   `~/.local/share/craft-anything/<versión>`, crea el comando `~/.local/bin/craft-anything-cli` e
   instala el autoarranque del puente. Acepta `--version`, `--prefix`, `--bin-dir`, `--archive`,
   `--sums`, `--force`, `--no-autostart` y `--dry-run` (`--help` muestra todo).

4. Comprueba el puente:

   ```sh
   craft-anything-bridge status
   craft-anything-bridge ensure   # lo arranca si no está vivo
   ```

   La primera vez crea un token en `~/.config/craft-anything/bridge.json` (0600). Para el modo
   profundo (323 herramientas, lee dentro del objetivo): `craft-anything-bridge restart --deep`
   con permiso del usuario.

5. Abre la skill `craft-anything` desde `/plu:` o pide al agente que la lea.

> La ruta `~/extensions/` es la que usa AntiGem para los plugins instalados. Si tu instalación
> guarda los plugins en otro sitio, ejecuta el instalador y el puente desde la carpeta real del
> plugin.

## Puente MCP local

El worker de AntiGem no puede lanzar procesos, así que el motor se arranca aparte y el plugin habla
con él por HTTP. El puente no usa dependencias npm:

```sh
craft-anything-bridge start      # o: node ~/extensions/craft-anything/bridge/server.mjs
craft-anything-bridge status
craft-anything-bridge stop
```

- Escucha en `127.0.0.1:8787` y exige un token guardado en
  `~/.config/craft-anything/bridge.json` (permisos `0600`).
- Por defecto expone 108 herramientas en Clean room; con `--deep`, 323.
- `GET /health` es público; `/tools`, `/call` y `/mcp` requieren `Authorization: Bearer <token>`.
- Si el CLI muere, se reinicia solo (máximo 5 fallos consecutivos).

## Autoarranque

`bash ~/extensions/craft-anything/scripts/autostart.sh install` (también lo ejecuta el instalador
del CLI) deja todo listo para no arrancar el puente a mano:

| Qué | Dónde |
| --- | --- |
| Comando `craft-anything-bridge` | `~/.local/bin/craft-anything-bridge` |
| Ruta del servidor y opciones | `~/.config/craft-anything/bridge.env` |
| Gancho silencioso | `~/.config/craft-anything/autostart.sh` |
| Terminal interactiva | bloque marcado en `~/.bashrc` y `~/.profile` |
| Tarea persistente de Android | JobScheduler cada 15 min (app `ai.antigem.api`) |
| Arranque tipo Termux | `~/.termux/boot/10-craft-anything.sh` (si existe `~/.termux`) |

Cada terminal comprueba el puente en segundo plano y solo lo arranca si no responde; no bloquea la
shell. `autostart.sh status` muestra qué está activo y `autostart.sh uninstall` lo quita sin tocar
el CLI, el token ni los proyectos.

El instalador registra además una **tarea persistente de Android** (JobScheduler, cada 15 minutos)
con la app `ai.antigem.api`: tras reiniciar el teléfono, el puente vuelve solo aunque no abras una
terminal. No hace falta cambiar Ajustes → Termux Support. Si la app no está disponible, el
instalador lo dice y el autoarranque de terminal sigue funcionando.

```sh
bash ~/extensions/craft-anything/scripts/autostart.sh job-install   # volver a registrarla
bash ~/extensions/craft-anything/scripts/autostart.sh job-remove    # cancelarla
```

Usa `--no-boot-job` al instalar si no quieres la tarea de Android. Android puede retrasar la tarea
por ahorro de batería; si tienes prisa, abrir una terminal arranca el puente al instante.

El plugin expone cinco herramientas estables:

| Herramienta | Para qué |
| --- | --- |
| `ca_status` | Puente, CLI, versión del motor y reinicios. |
| `ca_tools` | Catálogo con búsqueda, toolset y paginación. |
| `ca_call` | Ejecutar cualquier herramienta del motor por nombre. |
| `ca_projects` | Proyectos con `craft.json`, sin arrancar el motor. |
| `ca_help` | Pasos mínimos cuando falta algo. |

Detalles y ejemplos con `curl`: [`craft-anything/bridge/README.md`](craft-anything/bridge/README.md).

## Ejemplo de uso

Con el puente arrancado, pide al agente algo como «usa Craft Anything para inspeccionar este APK».
El agente llama a las herramientas del plugin y tú ves el resultado sin escribir comandos:

```text
ca_status
  Puente: OK en http://127.0.0.1:8787 (v1.1.1)
  CLI: instalado
  Motor: listo · craft-anything 0.6.1 · reinicios: 0
  Token: ~/.config/craft-anything/bridge.json
  Autoarranque: activo (terminal, ~/.bashrc y tarea de Android)

ca_tools { "query": "adb", "limit": 3 }
  Herramientas: 12 (desde 0, límite 3)
  - engines_install: Download and install an engine into Craft Anything's own folder…
  - engines_adb_check: Report whether Android platform-tools (adb) is installed…

ca_call { "tool": "list_toolsets", "arguments": {} }
  Essentials (37), Programs (55), Android apps (14), Java programs (6)…
```

Para un análisis que necesita leer dentro del objetivo, reinicia el puente con `--deep` y pide
permiso al usuario antes. En modo normal el motor trabaja en Clean room.

## Actualizar

- **Plugin:** en **Ajustes → Plugins personalizados de AntiGem → Repositorios**, busca una versión
  nueva y actualiza. También puedes instalar el ZIP de `craft-anything/` desde el mismo menú.
- **CLI:** vuelve a ejecutar el instalador con la versión nueva y `--force`:

  ```sh
  bash ~/extensions/craft-anything/scripts/install.sh --version 0.6.1 --force
  ```

  El token y los proyectos no se tocan. Si actualizas el plugin, reinicia el puente para que use
  el `server.mjs` nuevo: `craft-anything-bridge restart`.
- **Token:** se guarda en `~/.config/craft-anything/bridge.json` y se reutiliza entre arranques.
  No hace falta copiarlo al plugin: el worker lo lee de ese archivo.

## Problemas frecuentes

| Síntoma | Causa y solución |
| --- | --- |
| «No se pudo conectar con el puente» | El puente no está vivo. Ejecuta `craft-anything-bridge ensure`. |
| «command not found: craft-anything-bridge» | El autoarranque no está instalado: `bash ~/extensions/craft-anything/scripts/autostart.sh install`. |
| «CLI: no instalado» | Falta el motor. Ejecuta `bash ~/extensions/craft-anything/scripts/install.sh`. |
| «Puente 401» | Token ausente o desactualizado. Reinicia el puente; si persiste, revisa `~/.config/craft-anything/bridge.json`. |
| «falta glibc-runner» | Instálalo con los comandos que imprime el instalador (repo glibc de Termux). |
| La descarga se corta | El instalador reintenta y reanuda. Si sigue fallando, descarga el `.tar.gz` y `SHA256SUMS.txt` aparte y usa `--archive` y `--sums`. |
| La herramienta tarda más de 3 minutos | El host corta a los 180 s. Usa el CLI directamente para trabajos largos y explica por qué. |
| `ca_projects` no encuentra nada | Craft Anything crea los proyectos en `Documents/Craft Anything`; pasa `root` con la ruta real. |

## Desinstalar

```sh
# plugin: desde Ajustes → Plugins personalizados de AntiGem
bash ~/extensions/craft-anything/scripts/autostart.sh uninstall   # quita ganchos y tarea
rm -rf ~/.local/share/craft-anything
rm -f ~/.local/bin/craft-anything-cli
rm -rf ~/.config/craft-anything   # borra también el token y el puerto guardado
```

Los proyectos en `Documents/Craft Anything` no se borran con estos comandos.

## Hoja de ruta

- [x] **Fase 0 — viabilidad:** el CLI aarch64 arranca en el teléfono con `glibc-runner`.
- [x] **Fase 1 — esqueleto:** índice del repositorio, manifiesto, icono y skill inicial.
- [x] **Fase 2 — instalador:** descarga verificada del release, extracción, wrapper y `doctor`.
- [x] **Fase 3 — puente MCP:** servidor HTTP local sin dependencias, con token, reinicio y tests.
- [x] **Fase 4 — herramientas del plugin:** estado, catálogo, llamada genérica, proyectos y ayuda.
- [x] **Fase 5 — publicación:** README bilingüe, ejemplo de uso, versión 1.0.0 y guía de actualización.
- [x] **Fase 6 — autoarranque:** comando `craft-anything-bridge`, ganchos de terminal y de arranque,
  tarea opcional de Android y estado en `ca_status` (1.1.1).

## Estructura

```
antigem-plugins.json          índice para Ajustes → Repositorios
README.en.md                  misma guía en inglés
CHANGELOG.md                  historial de versiones
craft-anything/
  manifest.json               manifiesto del plugin
  icon.svg                    icono original
  worker.js                   cinco herramientas MCP
  scripts/install.sh          instalador verificado del CLI
  scripts/bridge.sh           start/stop/status/ensure del puente
  scripts/autostart.sh        ganchos de arranque y tarea de Android
  bridge/                     puente HTTP local (server, tests, guía)
  skills/craft-anything.md    guía para el agente
docs/architecture.md          decisiones técnicas y límites
```

## Licencia

MIT. Craft Anything es un proyecto independiente de ArtCraft Team, con licencia MIT OR Apache-2.0.
Este repositorio no incluye ni redistribuye su código: descarga los binarios oficiales.
