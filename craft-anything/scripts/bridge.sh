#!/system/bin/sh
# Arranca, para y comprueba el puente MCP de Craft Anything.
#
# Uso:
#   craft-anything-bridge <orden> [opciones]
#
# Órdenes:
#   start      Arranca el puente en segundo plano (si no está vivo).
#   stop       Para el puente que arrancó este script.
#   restart    Para y vuelve a arrancar.
#   status     Muestra el estado; sale con 1 si el puente no responde.
#   ensure     Arranca solo si hace falta, sin ruido (para el autoarranque).
#   logs       Muestra el final del registro.
#
# Opciones de start/restart:
#   --port N            Puerto local (por defecto el guardado, o 8787).
#   --server FILE       Ruta de bridge/server.mjs.
#   -- ARGS...          Argumentos extra para el puente (por ejemplo --deep).
#
# Variables (o en ~/.config/craft-anything/bridge.env):
#   CRAFT_ANYTHING_SERVER   Ruta de server.mjs.
#   CRAFT_ANYTHING_NODE     Ruta del ejecutable node.
#   CRAFT_ANYTHING_ARGS     Argumentos extra del puente.
#   CA_PORT                 Puerto por defecto.
#
# El token y el PID viven en ~/.config/craft-anything/bridge.json (0600).
# Solo escucha en 127.0.0.1.

set -u

HOME_DIR="${HOME:-/data/user/0/ai.antigem/files/home}"
CONFIG_DIR="${HOME_DIR}/.config/craft-anything"
CONFIG_FILE="${CONFIG_DIR}/bridge.json"
ENV_FILE="${CONFIG_DIR}/bridge.env"
STATE_DIR="${HOME_DIR}/.local/state/craft-anything"
LOG_FILE="${STATE_DIR}/bridge.log"
LOCK_FILE="${CONFIG_DIR}/bridge.lock"
SERVER=""
PORT=""
EXTRA_ARGS=""

# Rutas absolutas de respaldo: en un arranque sin PATH el comando puede no verse.
find_node() {
  if [ -n "${CRAFT_ANYTHING_NODE:-}" ] && [ -x "${CRAFT_ANYTHING_NODE}" ]; then
    printf '%s\n' "${CRAFT_ANYTHING_NODE}"
    return 0
  fi
  if command -v node >/dev/null 2>&1; then
    command -v node
    return 0
  fi
  for candidate in \
    /data/data/ai.antigem/files/usr/bin/node \
    /data/user/0/ai.antigem/files/usr/bin/node \
    /usr/bin/node; do
    [ -x "$candidate" ] && { printf '%s\n' "$candidate"; return 0; }
  done
  return 1
}

NODE="$(find_node)" || true

find_curl() {
  if command -v curl >/dev/null 2>&1; then
    command -v curl
    return 0
  fi
  for candidate in \
    /data/data/ai.antigem/files/usr/bin/curl \
    /data/user/0/ai.antigem/files/usr/bin/curl \
    /usr/bin/curl; do
    [ -x "$candidate" ] && { printf '%s\n' "$candidate"; return 0; }
  done
  return 1
}

CURL="$(find_curl)" || true

say() { printf '%s\n' "$*"; }
warn() { printf 'aviso: %s\n' "$*" >&2; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }

usage() {
  awk 'NR > 1 && /^#/ { sub(/^# ?/, ""); print; next } NR > 1 { exit }' "$0"
}

# Carga la configuración editable sin exigir que exista.
if [ -r "$ENV_FILE" ]; then
  # shellcheck disable=SC1090
  . "$ENV_FILE"
fi

# La configuración puede cambiar node, servidor, puerto y argumentos.
NODE="$(find_node)" || true
SERVER="${CRAFT_ANYTHING_SERVER:-}"
PORT="${CA_PORT:-}"
EXTRA_ARGS="${CRAFT_ANYTHING_ARGS:-}"

json_value() {
  [ -n "$NODE" ] || return 1
  "$NODE" -e '
    try {
      const data = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
      const value = data[process.argv[2]];
      if (value !== undefined && value !== null) process.stdout.write(String(value));
    } catch {}
  ' "$1" "$2" 2>/dev/null
}

config_port() {
  if [ -n "$PORT" ]; then printf '%s\n' "$PORT"; return 0; fi
  local saved
  saved="$(json_value "$CONFIG_FILE" port)"
  printf '%s\n' "${saved:-8787}"
}

config_pid() { json_value "$CONFIG_FILE" pid; }

health_url() { printf 'http://127.0.0.1:%s/health\n' "$1"; }

healthy() {
  [ -n "$CURL" ] || return 1
  "$CURL" -fsS -m 3 "$(health_url "$1")" >/dev/null 2>&1
}

resolve_server() {
  if [ -n "$SERVER" ] && [ -f "$SERVER" ]; then
    return 0
  fi
  local script_dir
  script_dir="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P 2>/dev/null || dirname -- "$0")"
  for candidate in \
    "$HOME_DIR/extensions/craft-anything/bridge/server.mjs" \
    "$script_dir/../bridge/server.mjs" \
    "$script_dir/../../craft-anything/bridge/server.mjs"; do
    if [ -f "$candidate" ]; then
      SERVER="$candidate"
      return 0
    fi
  done
  return 1
}

require_runtime() {
  [ -n "$NODE" ] || die "no encuentro node. Añádelo al PATH o define CRAFT_ANYTHING_NODE."
  resolve_server || die "no encuentro bridge/server.mjs. Pasa --server /ruta/al/server.mjs."
}

pid_alive() {
  [ -n "${1:-}" ] && [ -d "/proc/$1" ]
}

is_bridge_pid() {
  local pid="$1"
  pid_alive "$pid" || return 1
  # No matar un proceso ajeno que reutilice el PID.
  tr '\0' ' ' < "/proc/$pid/cmdline" 2>/dev/null | grep -q "server.mjs"
}

health_json() {
  [ -n "$CURL" ] || return 1
  "$CURL" -fsS -m 3 "$(health_url "$1")" 2>/dev/null
}

wait_healthy() {
  local port="$1" tries="${2:-20}"
  while [ "$tries" -gt 0 ]; do
    healthy "$port" && return 0
    tries=$((tries - 1))
    sleep 0.4
  done
  return 1
}

lock_acquire() {
  mkdir -p "$CONFIG_DIR" 2>/dev/null || true
  LOCK_DIR="${CONFIG_DIR}/bridge.lock.d"
  LOCK_HELD=0
  if mkdir "$LOCK_DIR" 2>/dev/null; then
    printf '%s\n' "$$" > "$LOCK_DIR/pid"
    LOCK_HELD=1
    return 0
  fi
  # Cerrojo huérfano: su dueño ya no existe.
  if [ -f "$LOCK_DIR/pid" ]; then
    stale="$(cat "$LOCK_DIR/pid" 2>/dev/null)"
    if [ -n "$stale" ] && ! pid_alive "$stale"; then
      rm -rf "$LOCK_DIR" 2>/dev/null || true
      if mkdir "$LOCK_DIR" 2>/dev/null; then
        printf '%s\n' "$$" > "$LOCK_DIR/pid"
        LOCK_HELD=1
        return 0
      fi
    fi
  fi
  return 1
}

release_lock() {
  [ "${LOCK_HELD:-0}" = 1 ] && rm -rf "$LOCK_DIR" 2>/dev/null
  LOCK_HELD=0
}

trap 'release_lock' EXIT INT TERM

do_start() {
  local port
  port="$(config_port)"
  require_runtime

  if healthy "$port"; then
    say "El puente ya está vivo en http://127.0.0.1:${port}"
    return 0
  fi

  lock_acquire || { warn "ya hay otro arranque en curso"; return 1; }

  mkdir -p "$STATE_DIR" "$CONFIG_DIR" || die "no puedo crear ${STATE_DIR}"

  # Registro acotado: si crece demasiado, se empieza de nuevo.
  if [ -f "$LOG_FILE" ] && [ "$(wc -c < "$LOG_FILE" 2>/dev/null || echo 0)" -gt 1048576 ]; then
    mv -f "$LOG_FILE" "${LOG_FILE}.1" 2>/dev/null || true
  fi

  say "Arrancando el puente en http://127.0.0.1:${port}…"
  # setsid + nohup: sobrevive al cierre de la terminal.
  # shellcheck disable=SC2086
  if command -v setsid >/dev/null 2>&1; then
    setsid nohup "$NODE" "$SERVER" --port "$port" ${EXTRA_ARGS} >>"$LOG_FILE" 2>&1 </dev/null &
  else
    nohup "$NODE" "$SERVER" --port "$port" ${EXTRA_ARGS} >>"$LOG_FILE" 2>&1 </dev/null &
  fi

  if wait_healthy "$port" 25; then
    say "Puente listo (PID $(config_pid || echo '?'))."
    say "  estado: craft-anything-bridge status"
    say "  registro: ${LOG_FILE}"
    return 0
  fi

  warn "el puente no respondió. Últimas líneas de ${LOG_FILE}:"
  tail -n 15 "$LOG_FILE" 2>/dev/null | sed 's/^/  /'
  return 1
}

do_stop() {
  local pid
  pid="$(config_pid)"
  if ! is_bridge_pid "$pid"; then
    # Puede haber un puente escuchando de una versión anterior sin PID útil.
    local port
    port="$(config_port)"
    if healthy "$port"; then
      die "hay un puente vivo en el puerto ${port} que no coincide con el PID guardado. Ciérralo a mano."
    fi
    say "El puente no está en marcha."
    return 0
  fi

  say "Parando el puente (PID ${pid})…"
  kill "$pid" 2>/dev/null || true
  local tries=25
  while [ "$tries" -gt 0 ] && pid_alive "$pid"; do
    tries=$((tries - 1))
    sleep 0.2
  done
  if pid_alive "$pid"; then
    warn "no terminó; enviando SIGKILL"
    kill -9 "$pid" 2>/dev/null || true
  fi

  local port
  port="$(config_port)"
  if healthy "$port"; then
    warn "el puerto ${port} sigue respondiendo; revisa qué proceso lo ocupa."
    return 1
  fi
  say "Puente parado."
}

do_status() {
  local port pid running cli engine child restarts autostart token_state
  port="$(config_port)"
  pid="$(config_pid)"

  if healthy "$port"; then
    running="sí"
    local body
    body="$(health_json "$port")"
    if [ -n "$NODE" ] && [ -n "$body" ]; then
      cli="$("$NODE" -e 'try{const h=JSON.parse(process.argv[1]);process.stdout.write(h.cli&&h.cli.exists?"instalado":"no instalado")}catch{process.stdout.write("?")}' "$body" 2>/dev/null)"
      engine="$("$NODE" -e 'try{const h=JSON.parse(process.argv[1]);process.stdout.write(h.engine?h.engine.name+" "+h.engine.version:"sin versión")}catch{process.stdout.write("?")}' "$body" 2>/dev/null)"
      child="$("$NODE" -e 'try{const h=JSON.parse(process.argv[1]);process.stdout.write(h.child&&h.child.ready?"listo":"parado")}catch{process.stdout.write("?")}' "$body" 2>/dev/null)"
      restarts="$("$NODE" -e 'try{const h=JSON.parse(process.argv[1]);process.stdout.write(String(h.child?h.child.restarts:0))}catch{process.stdout.write("?")}' "$body" 2>/dev/null)"
    fi
  else
    running="no"
  fi

  if [ -f "$CONFIG_FILE" ]; then token_state="presente"; else token_state="ausente"; fi
  if [ -r "$CONFIG_DIR/autostart.sh" ]; then autostart="instalado"; else autostart="no instalado"; fi

  say "Craft Anything · puente MCP"
  say "  estado:    ${running}"
  say "  puerto:    ${port}"
  say "  pid:       ${pid:-—}"
  if [ "$running" = "sí" ]; then
    say "  CLI:       ${cli:-?}"
    say "  motor:     ${child:-?} · ${engine:-?} · reinicios ${restarts:-?}"
  fi
  say "  token:     ${CONFIG_FILE} (${token_state})"
  say "  autoarranque: ${autostart}"
  say "  registro:  ${LOG_FILE}"

  [ "$running" = "sí" ] || return 1
  return 0
}

# --- Argumentos ---------------------------------------------------------------

case "${1:-}" in
  -h|--help) usage; exit 0 ;;
esac

ORDER="${1:-status}"
[ $# -gt 0 ] && shift

while [ $# -gt 0 ]; do
  case "$1" in
    --port) [ $# -ge 2 ] || die "--port necesita un valor"; PORT="$2"; shift 2 ;;
    --server) [ $# -ge 2 ] || die "--server necesita un valor"; SERVER="$2"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    --) shift; EXTRA_ARGS="$*"; break ;;
    *) EXTRA_ARGS="${EXTRA_ARGS:+$EXTRA_ARGS }$1"; shift ;;
  esac
done

# shellcheck disable=SC2086
case "$ORDER" in
  start|ensure)
    if [ "$ORDER" = "ensure" ]; then
      health_port="$(config_port)"
      healthy "$health_port" && exit 0
      do_start >/dev/null 2>&1
      exit $?
    fi
    do_start
    ;;
  stop) do_stop ;;
  restart) do_stop && do_start ;;
  status) do_status ;;
  logs) tail -n "${1:-40}" "$LOG_FILE" 2>/dev/null || say "Todavía no hay registro en ${LOG_FILE}." ;;
  *) die "orden desconocida: ${ORDER} (start|stop|restart|status|ensure|logs|--help)" ;;
esac
