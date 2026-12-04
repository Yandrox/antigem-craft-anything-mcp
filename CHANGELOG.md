# Changelog

## 1.1.1 — 2026-12-04

- La tarea de Android funciona aunque el proveedor integrado no exponga `termux-job-scheduler`:
  `autostart.sh` llama al receptor de `ai.antigem.api` con `termux-api-broadcast` (el mismo
  mecanismo de Termux:API). No hace falta cambiar Ajustes.
- `install` registra la tarea persistente automáticamente (`--no-boot-job` lo evita), guarda
  `~/.config/craft-anything/boot-job.state` y `ca_status` la muestra.
- Probado en el teléfono: trabajo 8787 `persisted` en JobScheduler, script de la tarea arranca el
  puente tras `stop` y `job-remove` lo cancela.

## 1.1.0 — 2026-12-04

- Autoarranque del puente: `scripts/autostart.sh` y `scripts/bridge.sh`
  (`start`, `stop`, `restart`, `status`, `ensure`, `logs`).
- Ganchos idempotentes en `~/.bashrc` y `~/.profile`; el puente arranca al abrir una terminal sin
  bloquearla. Gancho opcional `~/.termux/boot/` para entornos Termux compatibles.
- Tarea de Android persistente (JobScheduler cada 15 min, app `ai.antigem.api`) para arrancar el
  puente tras reiniciar el teléfono; el instalador la registra sola y `--no-boot-job` lo evita.
  Funciona aunque el proveedor integrado no exponga `termux-job-scheduler`.
- El instalador del CLI instala el autoarranque al terminar (`--no-autostart` lo omite).
- `ca_status` muestra el estado del autoarranque; los mensajes de error usan
  `craft-anything-bridge`.
- Probado: arranque desde una shell interactiva limpia, parada, reinicio, idempotencia,
  tarea persistente visible en JobScheduler, ejecución manual del script y desinstalación.

## 1.0.0 — 2026-12-04

- Plugin with five stable MCP tools: `ca_status`, `ca_tools`, `ca_call`, `ca_projects`, `ca_help`.
- Local bridge with token authentication, tool cache, persistent MCP child, exponential restart
  and clean shutdown.
- Verified installer for the official aarch64 CLI: SHA-256, extraction, wrapper and `doctor`.
- Spanish skill and bilingual README.
- End-to-end tests: 9 smoke tests in normal mode (108 tools), 9 in deep mode (323 tools), restart
  test and real calls from the plugin.

## 0.5.0

- Plugin tools tested from AntiGem: status, catalog, real call, projects and help.
- Updated skill with the bridge workflow.

## 0.4.2

- Fixed folder detection in `ca_projects` (`chrome.antigem.stat` only guarantees `isFile`).

## 0.4.0

- Added `worker.js` with the five MCP tools and `antigemFiles` permission.
- The bridge writes `port` and `pid` to `bridge.json` so the plugin discovers them.

## 0.3.0

- Moved the bridge inside the plugin folder so it travels in the ZIP.
- Added bridge documentation and tests.

## 0.2.0

- Added the verified CLI installer and updated the skill.

## 0.1.0

- Initial plugin manifest, icon, index and skill.
