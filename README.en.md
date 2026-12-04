# AntiGem × Craft Anything

[Español](README.md) · **English**

Plugin repository to use [Craft Anything](https://github.com/storytold/craft-anything) directly
from [AntiGem](https://antigem.ai): install the engine on the phone, start its MCP server and
expose its tools to the agent with a skill that explains the whole workflow.

> **Status:** 1.1.1 — plugin with five MCP tools, verified installer, local HTTP bridge with token,
> bridge autostart and a Spanish skill. See the [roadmap](#roadmap) and the
> [changelog](CHANGELOG.md).

## What this is

Craft Anything is a Rust engine that studies how a website, app or game works and lets you rebuild
your own version. Its CLI includes an MCP server with 108 tools in Clean room mode and 323 in deep
mode (`craft-anything-cli mcp`).

AntiGem runs plugins in a JavaScript worker without access to system processes. This repository
therefore combines three pieces:

| Piece | Role |
| --- | --- |
| `glibc-runner` + Craft Anything CLI | Runs the official engine on the phone (aarch64). |
| MCP bridge (`bridge/`) | Turns the CLI's stdio MCP into a local HTTP endpoint AntiGem can consume. |
| Autostart (`scripts/`) | Starts and watches the bridge without the agent launching it by hand. |
| `craft-anything/` plugin | Declares the MCP tools and the skill that teaches the agent how to use them. |

```
AntiGem agent
   │  MCP (local HTTP)
   ▼
craft-anything plugin  ──►  Node bridge (127.0.0.1:8787)
                                   │  stdio JSON-RPC
                                   ▼
                         craft-anything-cli mcp
                                   │
                                   ▼
                         glibc-runner + Rust engine
```

## Requirements

- AntiGem on Android **arm64** (aarch64).
- AntiGem terminal with `glibc-runner` (package from the Termux glibc repository).
- Node.js (bundled with AntiGem).
- `curl` or `wget`, `sha256sum` and `tar` (included in the AntiGem terminal).
- Free space: ~150 MB for the CLI and its libraries.
- Optional: `adb`, `rizin`, Java/JADX/Apktool, Frida, Ghidra… depending on the tools you need.

## Installation

1. Add this repository in **Settings → Custom AntiGem Plugins → Repositories**:
   `Yandrox/antigem-craft-anything-mcp`.
2. Install the **Craft Anything** plugin.
3. In the AntiGem terminal, install the engine:

   ```sh
   bash ~/extensions/craft-anything/scripts/install.sh
   ```

   The installer downloads the official aarch64 release (~64 MB), verifies its SHA-256, extracts
   it to `~/.local/share/craft-anything/<version>`, creates the
   `~/.local/bin/craft-anything-cli` command and installs the bridge autostart. It accepts
   `--version`, `--prefix`, `--bin-dir`, `--archive`, `--sums`, `--force`, `--no-autostart` and
   `--dry-run` (`--help` shows everything).

4. Check the bridge:

   ```sh
   craft-anything-bridge status
   craft-anything-bridge ensure   # starts it if it is not running
   ```

   The first run creates a token in `~/.config/craft-anything/bridge.json` (0600). For deep mode
   (323 tools, reads inside the target): `craft-anything-bridge restart --deep` with the user's
   permission.

5. Open the `craft-anything` skill from `/plu:` or ask the agent to read it.

> `~/extensions/` is where AntiGem installs plugins. If your installation keeps plugins somewhere
> else, run the installer and the bridge from the plugin's real folder.

## Local MCP bridge

AntiGem's worker cannot launch processes, so the engine runs separately and the plugin talks to it
over HTTP. The bridge has no npm dependencies:

```sh
craft-anything-bridge start      # or: node ~/extensions/craft-anything/bridge/server.mjs
craft-anything-bridge status
craft-anything-bridge stop
```

- Listens on `127.0.0.1:8787` and requires the token stored in
  `~/.config/craft-anything/bridge.json` (`0600`).
- Exposes 108 Clean room tools by default; with `--deep`, 323.
- `GET /health` is public; `/tools`, `/call` and `/mcp` require `Authorization: Bearer <token>`.
- Restarts the CLI automatically if it dies (at most 5 consecutive failures).

## Autostart

`bash ~/extensions/craft-anything/scripts/autostart.sh install` (the CLI installer runs it too)
takes care of starting the bridge so you do not have to:

| What | Where |
| --- | --- |
| `craft-anything-bridge` command | `~/.local/bin/craft-anything-bridge` |
| Server path and options | `~/.config/craft-anything/bridge.env` |
| Silent hook | `~/.config/craft-anything/autostart.sh` |
| Interactive terminal | marked block in `~/.bashrc` and `~/.profile` |
| Persistent Android job | JobScheduler every 15 min (`ai.antigem.api` app) |
| Termux-style boot | `~/.termux/boot/10-craft-anything.sh` (if `~/.termux` exists) |

Every terminal checks the bridge in the background and only starts it when it is not answering;
the shell is never blocked. `autostart.sh status` shows what is active and `autostart.sh uninstall`
removes it without touching the CLI, the token or the projects.

The installer also registers a **persistent Android job** (JobScheduler, every 15 minutes) through
the `ai.antigem.api` app: after a phone reboot the bridge comes back on its own even with no
terminal open. There is no need to change Settings → Termux Support. If the app is unavailable the
installer says so and terminal autostart keeps working.

```sh
bash ~/extensions/craft-anything/scripts/autostart.sh job-install   # register it again
bash ~/extensions/craft-anything/scripts/autostart.sh job-remove    # cancel it
```

Use `--no-boot-job` when installing if you do not want the Android job. Android may delay it to
save battery; if you are in a hurry, opening a terminal starts the bridge immediately.

The plugin exposes five stable tools:

| Tool | Purpose |
| --- | --- |
| `ca_status` | Bridge, CLI, engine version and restarts. |
| `ca_tools` | Catalog with search, toolset and pagination. |
| `ca_call` | Run any engine tool by name. |
| `ca_projects` | Projects with `craft.json`, without starting the engine. |
| `ca_help` | Minimal steps when something is missing. |

Details and `curl` examples: [`craft-anything/bridge/README.md`](craft-anything/bridge/README.md).

## Usage example

With the bridge running, ask the agent something like "use Craft Anything to inspect this APK".
The agent calls the plugin tools and you see the result without typing commands:

```text
ca_status
  Bridge: OK at http://127.0.0.1:8787 (v1.1.1)
  CLI: installed
  Engine: ready · craft-anything 0.6.1 · restarts: 0
  Token: ~/.config/craft-anything/bridge.json
  Autostart: active (terminal, ~/.bashrc and Android job)

ca_tools { "query": "adb", "limit": 3 }
  Tools: 12 (from 0, limit 3)
  - engines_install: Download and install an engine into Craft Anything's own folder…
  - engines_adb_check: Report whether Android platform-tools (adb) is installed…

ca_call { "tool": "list_toolsets", "arguments": {} }
  Essentials (37), Programs (55), Android apps (14), Java programs (6)…
```

For analysis that needs to read inside the target, restart the bridge with `--deep` and ask the
user for permission first. In normal mode the engine works in Clean room.

## Updating

- **Plugin:** in **Settings → Custom AntiGem Plugins → Repositories**, look for a new version and
  update. You can also install the ZIP of `craft-anything/` from the same menu.
- **CLI:** run the installer again with the new version and `--force`:

  ```sh
  bash ~/extensions/craft-anything/scripts/install.sh --version 0.6.1 --force
  ```

  The token and projects are untouched. If you update the plugin, restart the bridge so it uses
  the new `server.mjs`: `craft-anything-bridge restart`.
- **Token:** stored in `~/.config/craft-anything/bridge.json` and reused across starts. You do not
  need to copy it into the plugin: the worker reads it from that file.

## Troubleshooting

| Symptom | Cause and fix |
| --- | --- |
| "Could not connect to the bridge" | The bridge is not running. Run `craft-anything-bridge ensure`. |
| "command not found: craft-anything-bridge" | Autostart is not installed: `bash ~/extensions/craft-anything/scripts/autostart.sh install`. |
| "CLI: not installed" | The engine is missing. Run `bash ~/extensions/craft-anything/scripts/install.sh`. |
| "Bridge 401" | Missing or stale token. Restart the bridge; if it persists, check `~/.config/craft-anything/bridge.json`. |
| "missing glibc-runner" | Install it with the commands printed by the installer (Termux glibc repository). |
| Download keeps dropping | The installer retries and resumes. If it still fails, download the `.tar.gz` and `SHA256SUMS.txt` separately and use `--archive` and `--sums`. |
| Tool takes longer than 3 minutes | The host cuts off at 180 s. Use the CLI directly for long jobs and explain why. |
| `ca_projects` finds nothing | Craft Anything creates projects in `Documents/Craft Anything`; pass `root` with the real path. |

## Uninstall

```sh
# plugin: from Settings → Custom AntiGem Plugins
bash ~/extensions/craft-anything/scripts/autostart.sh uninstall   # hooks and job
rm -rf ~/.local/share/craft-anything
rm -f ~/.local/bin/craft-anything-cli
rm -rf ~/.config/craft-anything   # also removes the token and saved port
```

Projects in `Documents/Craft Anything` are not removed by these commands.

## Roadmap

- [x] **Phase 0 — feasibility:** the aarch64 CLI starts on the phone with `glibc-runner`.
- [x] **Phase 1 — skeleton:** repository index, manifest, icon and initial skill.
- [x] **Phase 2 — installer:** verified release download, extraction, wrapper and `doctor`.
- [x] **Phase 3 — MCP bridge:** dependency-free local HTTP server with token, restart and tests.
- [x] **Phase 4 — plugin tools:** status, catalog, generic call, projects and help.
- [x] **Phase 5 — publication:** bilingual README, usage example, version 1.0.0 and update guide.
- [x] **Phase 6 — autostart:** `craft-anything-bridge` command, terminal and boot hooks, optional
  Android job and autostart status in `ca_status` (1.1.1).

## Layout

```
antigem-plugins.json          index for Settings → Repositories
README.en.md                  same guide in English
CHANGELOG.md                  version history
craft-anything/
  manifest.json               plugin manifest
  icon.svg                    original icon
  worker.js                   five MCP tools
  scripts/install.sh          verified CLI installer
  scripts/bridge.sh           bridge start/stop/status/ensure
  scripts/autostart.sh        startup hooks and Android job
  bridge/                     local HTTP bridge (server, tests, guide)
  skills/craft-anything.md    agent guide
docs/architecture.md          technical decisions and limits
```

## License

MIT. Craft Anything is an independent project by ArtCraft Team, licensed MIT OR Apache-2.0. This
repository does not include or redistribute its code: it downloads the official binaries.
