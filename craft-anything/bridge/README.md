# Puente MCP

Servidor HTTP local que mantiene vivo `craft-anything-cli mcp` y lo expone al plugin de AntiGem.
Node puro, sin dependencias npm ni CDN.

```
Plugin AntiGem ──fetch──► 127.0.0.1:8787 ──stdio JSON-RPC──► craft-anything-cli mcp
```

## Arranque

Primero instala el CLI (`../scripts/install.sh`), que también deja el autoarranque. Después usa el
comando instalado (o `scripts/bridge.sh` desde el repositorio):

```sh
craft-anything-bridge start      # en segundo plano, sobrevive a la terminal
craft-anything-bridge status
craft-anything-bridge stop

# equivalente manual, sin autoarranque:
node ~/extensions/craft-anything/bridge/server.mjs
```

Si trabajas desde la raíz del repositorio, la ruta es `bash craft-anything/scripts/bridge.sh start`.

Salida esperada:

```
Craft Anything bridge 1.1.1
  escuchando: http://127.0.0.1:8787
  token: /data/user/0/ai.antigem/files/home/.config/craft-anything/bridge.json (creado, 0600)
  CLI: /data/user/0/ai.antigem/files/home/.local/bin/craft-anything-cli
```

El token se genera la primera vez y se reutiliza. El mismo archivo guarda el puerto y el PID del
puente para que el plugin los descubra. Para verlo:

```sh
cat ~/.config/craft-anything/bridge.json
```

No lo publiques ni lo pegues en capturas. El puente solo escucha en loopback.

### Autoarranque

`bash ../scripts/autostart.sh install` copia `bridge.sh` a `~/.local/bin/craft-anything-bridge` y
añade un gancho silencioso a `~/.bashrc` y `~/.profile`: si el puente no responde, se arranca en
segundo plano. `autostart.sh status` lo comprueba y `uninstall` lo quita. En entornos con scripts
de arranque de Termux también deja `~/.termux/boot/10-craft-anything.sh`. Además registra una tarea
persistente de Android (JobScheduler cada 15 min, app `ai.antigem.api`) que sobrevive reinicios;
se controla con `job-install` y `job-remove`.

### Modos

| Modo | Herramientas | Cuándo |
| --- | --- | --- |
| Normal (por defecto) | 108 | Clean room: no lee dentro del objetivo. |
| `--deep` | 323 | Análisis profundo: código, archivos y fuente del objetivo. |
| `--restricted` | variable | Host compartido; apaga herramientas que actúan sobre el dispositivo. |

`--allow-run` permite herramientas que ejecutan código o cambian el dispositivo. Sin ese flag el
motor las sigue pidiendo consentimiento. `--allow-web` y `--allow-capture` habilitan esas familias
en modo restringido.

### Opciones frecuentes

```sh
node ~/extensions/craft-anything/bridge/server.mjs --deep
node ~/extensions/craft-anything/bridge/server.mjs --project /sdcard/Craft/Proyecto.cany
node ~/extensions/craft-anything/bridge/server.mjs --port 8787 --verbose
node ~/extensions/craft-anything/bridge/server.mjs --help
```

## Endpoints

Todos exigen `Authorization: Bearer <token>` salvo `GET /health` (estado básico, sin rutas ni
secretos).

| Método | Ruta | Para qué |
| --- | --- | --- |
| `GET` | `/health` | ¿Puente vivo? ¿CLI listo? |
| `GET` | `/tools?q=&toolset=&limit=&offset=&schema=1` | Catálogo filtrado y paginado. |
| `POST` | `/call` | `{ "tool": "...", "arguments": {...}, "timeoutMs": 120000 }` |
| `POST` | `/mcp` | JSON-RPC 2.0 de MCP (`initialize`, `ping`, `tools/list`, `tools/call`). |

Ejemplos:

```sh
TOKEN=$(node -p "require(process.env.HOME + '/.config/craft-anything/bridge.json').token")
curl -s -H "Authorization: Bearer $TOKEN" \
  'http://127.0.0.1:8787/tools?q=adb&limit=3'
curl -s -X POST -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"tool":"list_toolsets","arguments":{}}' \
  http://127.0.0.1:8787/call
```

`/call` devuelve `{ ok, text, result }`. Si el motor marca `isError`, `ok` es `false` pero la
respuesta HTTP sigue siendo 200: el error es del contenido, no del transporte.

## Comportamiento

- Un solo hijo MCP persistente, inicializado al arrancar.
- Si el CLI muere, se reinicia con espera exponencial (máximo 5 fallos consecutivos).
- Si el CLI no está instalado, el puente sigue en pie y `/health` lo indica; `/tools` y `/call`
  responden 503 con la instrucción de instalación.
- Caché del catálogo durante 60 s; se invalida al cambiar de toolset. `?refresh=1` la fuerza.
- CORS abierto (el worker del plugin lo necesita), pero el token sigue siendo obligatorio.
- Cuerpo máximo: 8 MB. Tiempo máximo por herramienta: 10 minutos.

## Pruebas

Con el CLI instalado (o apuntando a uno temporal con `--cli`):

```sh
cd ~/extensions/craft-anything
node bridge/test/smoke.mjs --cli ~/.local/bin/craft-anything-cli
SMOKE_DEEP=1 node bridge/test/smoke.mjs --cli ~/.local/bin/craft-anything-cli
node bridge/test/restart.mjs --cli ~/.local/bin/craft-anything-cli
```

- `smoke.mjs`: salud, token, catálogo, filtros, llamada real, MCP, notificación y herramienta
  inexistente.
- `restart.mjs`: mata el CLI y comprueba que vuelve con otro PID y sigue respondiendo.

## Seguridad

- Escucha solo en `127.0.0.1`; no abre la red.
- Token aleatorio de 32 bytes, archivo `0600`, comparación en tiempo constante.
- El puente no elige herramientas por su cuenta: solo ejecuta lo que pida el agente.
- En modo normal no lee dentro del objetivo. `--deep` y `--allow-run` son decisiones explícitas.
- No redistribuye el binario: usa el release oficial verificado por el instalador.
