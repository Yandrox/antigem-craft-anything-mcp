#!/system/bin/sh
# Instala el autoarranque del puente MCP de Craft Anything.
#
# Uso:
#   bash scripts/autostart.sh <orden> [opciones]
#
# Órdenes:
#   install     Instala el comando del puente y los ganchos de arranque.
#   uninstall   Quita los ganchos y el comando del puente.
#   status      Muestra qué partes del autoarranque están activas.
#   job-install Registra una tarea de Android que revisa el puente cada 15 min
#               y sobrevive reinicios. Usa la app ai.antigem.api; si el
#               proveedor integrado no expone JobScheduler, habla con su
#               receptor directamente (la app ya está instalada).
#   job-remove  Cancela esa tarea.
#
# Opciones de install:
#   --no-shell         No toca ~/.bashrc ni ~/.profile.
#   --no-termux-boot   No crea ~/.termux/boot/10-craft-anything.sh.
#   --no-boot-job      No registra la tarea persistente de Android.
#   --quiet            Menos salida.
#
# Qué hace install:
#   1. Copia scripts/bridge.sh a ~/.local/bin/craft-anything-bridge.
#   2. Guarda la ruta real de server.mjs en ~/.config/craft-anything/bridge.env.
#   3. Crea ~/.config/craft-anything/autostart.sh (arranque silencioso).
#   4. Añade un bloque marcado a ~/.bashrc y ~/.profile: cada terminal
#      interactiva comprueba el puente sin bloquearse.
#   5. Si existe ~/.termux, deja ~/.termux/boot/10-craft-anything.sh para los
#      entornos que ejecutan scripts de arranque de Termux.
#   6. Registra una tarea persistente de Android (cada 15 min) para que el
#      puente se recupere tras reiniciar el teléfono sin abrir una terminal.
#
# El worker del plugin no puede lanzar procesos: el autoarranque vive aquí.
# Es idempotente: puedes ejecutarlo las veces que quieras.

set -u

HOME_DIR="${HOME:-/data/user/0/ai.antigem/files/home}"
BIN_DIR="${HOME_DIR}/.local/bin"
CONFIG_DIR="${HOME_DIR}/.config/craft-anything"
HOOK="${CONFIG_DIR}/autostart.sh"
ENV_FILE="${CONFIG_DIR}/bridge.env"
BRIDGE_BIN="${BIN_DIR}/craft-anything-bridge"
BOOT_SCRIPT="${HOME_DIR}/.termux/boot/10-craft-anything.sh"
JOB_SCRIPT="${CONFIG_DIR}/boot-job.sh"
JOB_STATE="${CONFIG_DIR}/boot-job.state"
JOB_ID=8787
JOB_PERIOD_MS=900000
MARK_BEGIN="# >>> craft-anything autostart >>>"
MARK_END="# <<< craft-anything autostart <<<"
SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P 2>/dev/null || dirname -- "$0")"
PLUGIN_DIR="$(CDPATH= cd -- "${SCRIPT_DIR}/.." && pwd -P 2>/dev/null || printf '%s\n' "${SCRIPT_DIR}/..")"
SERVER="${PLUGIN_DIR}/bridge/server.mjs"

# El receptor de JobScheduler vive en la app ai.antigem.api. El comando
# termux-job-scheduler solo lo usa si el proveedor elegido lo permite; si no,
# llamamos al mismo receptor directamente.
JOB_BROADCAST=""
for candidate in \
  "${HOME_DIR}/../usr/libexec/termux-api-broadcast" \
  /data/data/ai.antigem/files/usr/libexec/termux-api-broadcast \
  /data/user/0/ai.antigem/files/usr/libexec/termux-api-broadcast; do
  if [ -x "$candidate" ]; then JOB_BROADCAST="$candidate"; break; fi
done

SHELL_HOOK=1
TERMUX_BOOT=1
BOOT_JOB=1
QUIET=0

say() { [ "$QUIET" -eq 1 ] || printf '%s\n' "$*"; }
warn() { printf 'aviso: %s\n' "$*" >&2; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }

usage() {
  awk 'NR > 1 && /^#/ { sub(/^# ?/, ""); print; next } NR > 1 { exit }' "$0"
}

write_hook() {
  mkdir -p "$CONFIG_DIR" || die "no puedo crear ${CONFIG_DIR}"
  cat > "$HOOK" <<'EOF'
# Craft Anything · autoarranque del puente MCP.
# Generado por scripts/autostart.sh: no hace falta editarlo.
# Si el puente no está vivo, lo arranca en segundo plano sin frenar la terminal.
if [ -x "$HOME/.local/bin/craft-anything-bridge" ]; then
  ( "$HOME/.local/bin/craft-anything-bridge" ensure >/dev/null 2>&1 & )
fi
EOF
  chmod 700 "$HOOK"
}

write_env() {
  mkdir -p "$CONFIG_DIR" || die "no puedo crear ${CONFIG_DIR}"
  if [ -f "$ENV_FILE" ]; then
    # Mantiene el resto de ajustes (puerto, argumentos) y refresca la ruta del servidor.
    if grep -q '^CRAFT_ANYTHING_SERVER=' "$ENV_FILE" 2>/dev/null; then
      awk -v server="$SERVER" '
        /^CRAFT_ANYTHING_SERVER=/ { print "CRAFT_ANYTHING_SERVER=" server; next }
        { print }
      ' "$ENV_FILE" > "${ENV_FILE}.tmp" && mv -f "${ENV_FILE}.tmp" "$ENV_FILE"
    else
      printf 'CRAFT_ANYTHING_SERVER=%s\n' "$SERVER" >> "$ENV_FILE"
    fi
    chmod 600 "$ENV_FILE" 2>/dev/null || true
    return 0
  fi
  {
    printf '# Configuración del puente Craft Anything (editable).\n'
    printf 'CRAFT_ANYTHING_SERVER=%s\n' "$SERVER"
    printf '# CRAFT_ANYTHING_ARGS=--deep\n'
    printf '# CA_PORT=8787\n'
  } > "$ENV_FILE"
  chmod 600 "$ENV_FILE"
}

install_bridge_bin() {
  [ -f "${SCRIPT_DIR}/bridge.sh" ] || die "falta ${SCRIPT_DIR}/bridge.sh"
  mkdir -p "$BIN_DIR" || die "no puedo crear ${BIN_DIR}"
  cp "${SCRIPT_DIR}/bridge.sh" "$BRIDGE_BIN"
  chmod 755 "$BRIDGE_BIN"
}

has_block() {
  [ -f "$1" ] && grep -qF "$MARK_BEGIN" "$1" 2>/dev/null
}

add_block() {
  local file="$1"
  has_block "$file" && return 0
  mkdir -p "$(dirname -- "$file")" 2>/dev/null || true
  {
    printf '\n%s\n' "$MARK_BEGIN"
    printf '[ -r "$HOME/.config/craft-anything/autostart.sh" ] && . "$HOME/.config/craft-anything/autostart.sh"\n'
    printf '%s\n' "$MARK_END"
  } >> "$file" || die "no puedo escribir en ${file}"
}

remove_block() {
  local file="$1"
  [ -f "$file" ] || return 0
  has_block "$file" || return 0
  awk -v begin="$MARK_BEGIN" -v end="$MARK_END" '
    $0 == begin { skip = 1; next }
    $0 == end { skip = 0; next }
    skip != 1 { print }
  ' "$file" > "${file}.craft-anything.tmp" && mv -f "${file}.craft-anything.tmp" "$file"
}

write_termux_boot() {
  [ "$TERMUX_BOOT" -eq 1 ] || return 0
  [ -d "${HOME_DIR}/.termux" ] || return 0
  mkdir -p "$(dirname -- "$BOOT_SCRIPT")" 2>/dev/null || true
  cat > "$BOOT_SCRIPT" <<'EOF'
#!/system/bin/sh
# Craft Anything · gancho de arranque para entornos Termux compatibles.
: "${HOME:=/data/user/0/ai.antigem/files/home}"
sleep 3
exec "$HOME/.local/bin/craft-anything-bridge" ensure
EOF
  chmod 700 "$BOOT_SCRIPT"
  say "  gancho Termux:    ${BOOT_SCRIPT}"
}

job_list() {
  if command -v termux-job-scheduler >/dev/null 2>&1; then
    termux-job-scheduler -p 2>/dev/null && return 0
  fi
  [ -n "$JOB_BROADCAST" ] || return 1
  "$JOB_BROADCAST" JobScheduler --ez pending true 2>/dev/null
}

job_supported() {
  job_list >/dev/null 2>&1
}

job_pending() {
  job_list 2>/dev/null | grep -q "Job ${JOB_ID}\|boot-job\.sh"
}

job_schedule() {
  if command -v termux-job-scheduler >/dev/null 2>&1; then
    if termux-job-scheduler \
      --script "$JOB_SCRIPT" \
      --job-id "$JOB_ID" \
      --period-ms "$JOB_PERIOD_MS" \
      --persisted true \
      --battery-not-low false \
      --network any >/dev/null 2>&1; then
      return 0
    fi
  fi
  [ -n "$JOB_BROADCAST" ] || return 1
  "$JOB_BROADCAST" JobScheduler \
    --es script "$JOB_SCRIPT" \
    --ei job_id "$JOB_ID" \
    --ei period_ms "$JOB_PERIOD_MS" \
    --ez persisted true \
    --ez battery_not_low false \
    --es network any >/dev/null 2>&1
}

job_cancel() {
  if command -v termux-job-scheduler >/dev/null 2>&1; then
    termux-job-scheduler --cancel --job-id "$JOB_ID" >/dev/null 2>&1 || true
  fi
  if [ -n "$JOB_BROADCAST" ]; then
    "$JOB_BROADCAST" JobScheduler --ez cancel true --ei job_id "$JOB_ID" >/dev/null 2>&1 || true
  fi
  rm -f "$JOB_STATE" 2>/dev/null || true
}

mark_job() {
  printf 'job_id=%s\nperiod_ms=%s\n' "$JOB_ID" "$JOB_PERIOD_MS" > "$JOB_STATE" || return 1
  chmod 600 "$JOB_STATE" 2>/dev/null || true
}

write_job_script() {
  mkdir -p "$CONFIG_DIR" || return 1
  cat > "$JOB_SCRIPT" <<'EOF'
#!/system/bin/sh
# Revisa el puente Craft Anything; lo arranca si no está vivo.
: "${HOME:=/data/user/0/ai.antigem/files/home}"
exec "$HOME/.local/bin/craft-anything-bridge" ensure
EOF
  chmod 700 "$JOB_SCRIPT"
}

do_install() {
  local job_state="no"
  say "Craft Anything · autoarranque"
  install_bridge_bin
  say "  comando:          ${BRIDGE_BIN}"
  write_env
  say "  configuración:    ${ENV_FILE}"
  write_hook
  say "  gancho:           ${HOOK}"

  if [ "$SHELL_HOOK" -eq 1 ]; then
    add_block "${HOME_DIR}/.bashrc"
    add_block "${HOME_DIR}/.profile"
    say "  terminal:         ~/.bashrc y ~/.profile"
  fi

  write_termux_boot

  if [ "$BOOT_JOB" -eq 1 ]; then
    write_job_script || warn "no puedo crear ${JOB_SCRIPT}"
    if job_schedule; then
      job_state="si"
      mark_job || true
      say "  tarea Android:    registrada (cada 15 min, persistente)"
    elif job_supported; then
      warn "no se pudo registrar la tarea Android; prueba: bash ${SCRIPT_DIR}/autostart.sh job-install"
    else
      rm -f "$JOB_STATE" 2>/dev/null || true
      say "  tarea Android:    no disponible (falta la app ai.antigem.api)"
    fi
  fi

  say ""
  say "Listo. El puente se arranca solo:"
  say "  - al abrir una terminal interactiva (~/.bashrc y ~/.profile)"
  if [ "$job_state" = "si" ]; then
    say "  - tras reiniciar el teléfono (tarea de Android persistente)"
  else
    say "  - tras reiniciar el teléfono, si registras la tarea:"
    say "    bash ${SCRIPT_DIR}/autostart.sh job-install"
  fi
  say "Comprueba ahora:  craft-anything-bridge status"
}

do_uninstall() {
  say "Craft Anything · quitar autoarranque"
  job_cancel
  remove_block "${HOME_DIR}/.bashrc"
  remove_block "${HOME_DIR}/.profile"
  rm -f "$HOOK" "$BOOT_SCRIPT" "$BRIDGE_BIN" "$JOB_SCRIPT" "$JOB_STATE" 2>/dev/null || true
  say "  ganchos, tarea de Android y comando del puente eliminados."
  say "  El CLI, el token y los proyectos no se tocan."
}

do_status() {
  local ok=0 jobs="" job_registered=0
  say "Craft Anything · autoarranque"
  if [ -x "$BRIDGE_BIN" ]; then say "  comando:          ${BRIDGE_BIN}"; else say "  comando:          no instalado"; ok=1; fi
  if [ -r "$HOOK" ]; then say "  gancho:           ${HOOK}"; else say "  gancho:           no instalado"; ok=1; fi
  if has_block "${HOME_DIR}/.bashrc"; then say "  ~/.bashrc:        activo"; else say "  ~/.bashrc:        sin bloque"; ok=1; fi
  if has_block "${HOME_DIR}/.profile"; then say "  ~/.profile:       activo"; else say "  ~/.profile:       sin bloque"; ok=1; fi
  if [ -f "$BOOT_SCRIPT" ]; then say "  arranque Termux:  ${BOOT_SCRIPT}"; else say "  arranque Termux:  no instalado"; fi

  jobs="$(job_list 2>/dev/null || true)"
  if printf '%s\n' "$jobs" | grep -q "Job ${JOB_ID}\|boot-job\.sh"; then
    job_registered=1
    say "  tarea Android:    registrada (cada 15 min, persistente)"
  elif [ -n "$jobs" ]; then
    say "  tarea Android:    sin registrar (job-install)"
  elif [ -n "$JOB_BROADCAST" ]; then
    say "  tarea Android:    no disponible (no responde ai.antigem.api)"
  else
    say "  tarea Android:    no disponible (falta ai.antigem.api)"
  fi

  if [ "$ok" -eq 0 ]; then
    say ""
    say "Autoarranque activo:"
    say "  - al abrir una terminal interactiva (~/.bashrc)"
    say "  - en shells de inicio de sesión (~/.profile)."
    [ "$job_registered" -eq 1 ] && say "  - tras reiniciar el teléfono (tarea Android persistente)."
    return 0
  fi
  return 1
}

do_job_install() {
  job_supported || die "no encuentro la app ai.antigem.api ni un JobScheduler utilizable."
  [ -x "$BRIDGE_BIN" ] || die "primero ejecuta: bash ${SCRIPT_DIR}/autostart.sh install"
  write_job_script || die "no puedo crear ${JOB_SCRIPT}"
  job_schedule || die "no se pudo registrar la tarea"
  mark_job || warn "no puedo guardar el estado de la tarea"
  say "Tarea registrada: revisa el puente cada 15 min y sobrevive reinicios."
}

do_job_remove() {
  job_supported || die "no encuentro la app ai.antigem.api ni un JobScheduler utilizable."
  job_cancel
  rm -f "$JOB_SCRIPT" 2>/dev/null || true
  say "Tarea cancelada."
}

# --- Argumentos ---------------------------------------------------------------

ORDER="${1:-status}"
[ $# -gt 0 ] && shift

while [ $# -gt 0 ]; do
  case "$1" in
    --no-shell) SHELL_HOOK=0; shift ;;
    --no-termux-boot) TERMUX_BOOT=0; shift ;;
    --no-boot-job) BOOT_JOB=0; shift ;;
    --quiet) QUIET=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) die "opción desconocida: $1 (usa --help)" ;;
  esac
done

case "$ORDER" in
  install) do_install ;;
  uninstall) do_uninstall ;;
  status) do_status ;;
  job-install) do_job_install ;;
  job-remove) do_job_remove ;;
  -h|--help) usage ;;
  *) die "orden desconocida: ${ORDER} (install|uninstall|status|job-install|job-remove|--help)" ;;
esac
