#!/system/bin/sh
# Instala el CLI oficial de Craft Anything (Linux aarch64) en la terminal de AntiGem.
#
# Uso:
#   bash scripts/install.sh [opciones]
#
# Opciones:
#   --version VERSION   Versión del release (por defecto 0.6.1).
#   --prefix DIR        Dónde se instala (por defecto ~/.local/share/craft-anything).
#   --bin-dir DIR       Dónde se crea el comando (por defecto ~/.local/bin).
#   --archive FILE      Usa un .tar.gz ya descargado en vez de descargarlo.
#   --sums FILE         Usa un SHA256SUMS.txt local (con --archive).
#   --force             Reinstala aunque la versión ya funcione.
#   --dry-run           Comprueba el entorno y muestra el plan sin instalar.
#   --no-autostart      No instala el autoarranque del puente.
#   -h, --help          Muestra esta ayuda.
#
# Requisitos: Android aarch64, glibc-runner, curl (o wget), sha256sum y tar.
# Al terminar instala el autoarranque del puente (scripts/autostart.sh).

set -eu

DEFAULT_VERSION="0.6.1"
REPO="storytold/craft-anything"
VERSION="$DEFAULT_VERSION"
PREFIX="${HOME:-/data/user/0/ai.antigem/files/home}/.local/share/craft-anything"
BIN_DIR="${HOME:-/data/user/0/ai.antigem/files/home}/.local/bin"
ARCHIVE=""
SUMS=""
FORCE=0
DRY_RUN=0
AUTOSTART=1

say()  { printf '%s\n' "$*"; }
warn() { printf 'aviso: %s\n' "$*" >&2; }
die()  { printf 'error: %s\n' "$*" >&2; exit 1; }

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P 2>/dev/null || dirname -- "$0")"

install_autostart() {
  [ "$AUTOSTART" -eq 1 ] || return 0
  if [ -f "${SCRIPT_DIR}/autostart.sh" ]; then
    say ""
    say "Instalando el autoarranque del puente…"
    sh "${SCRIPT_DIR}/autostart.sh" install --quiet || warn "no se pudo instalar el autoarranque"
  else
    warn "no encuentro ${SCRIPT_DIR}/autostart.sh; instala el autoarranque a mano"
  fi
}

usage() {
  awk 'NR > 1 && /^#/ { sub(/^# ?/, ""); print; next } NR > 1 { exit }' "$0"
}

while [ $# -gt 0 ]; do
  case "$1" in
    --version) [ $# -ge 2 ] || die "--version necesita un valor"; VERSION="$2"; shift 2 ;;
    --prefix)  [ $# -ge 2 ] || die "--prefix necesita un valor";  PREFIX="$2";  shift 2 ;;
    --bin-dir) [ $# -ge 2 ] || die "--bin-dir necesita un valor"; BIN_DIR="$2"; shift 2 ;;
    --archive) [ $# -ge 2 ] || die "--archive necesita un valor"; ARCHIVE="$2"; shift 2 ;;
    --sums)    [ $# -ge 2 ] || die "--sums necesita un valor";    SUMS="$2";    shift 2 ;;
    --force)   FORCE=1; shift ;;
    --dry-run) DRY_RUN=1; shift ;;
    --no-autostart) AUTOSTART=0; shift ;;
    -h|--help) usage; exit 0 ;;
    *) die "opción desconocida: $1 (usa --help)" ;;
  esac
done

# --- Comprobaciones de entorno -------------------------------------------------

ARCH="$(uname -m)"
case "$ARCH" in
  aarch64|arm64) ;;
  *) die "arquitectura no soportada: $ARCH (se necesita Android aarch64)" ;;
esac

RUNNER="$(command -v glibc-runner 2>/dev/null || true)"
[ -n "$RUNNER" ] || die "falta glibc-runner. Instálalo con:
  pkg install -y glibc-repo
  pkg update -y
  DEBIAN_FRONTEND=noninteractive apt-get -y \\
    -o Dpkg::Options::=--force-confold \\
    -o Dpkg::Options::=--force-confdef install glibc-runner"

command -v sha256sum >/dev/null 2>&1 || die "falta sha256sum"
command -v tar >/dev/null 2>&1 || die "falta tar"

TARBALL="craft-anything-${VERSION}-linux-aarch64.tar.gz"
RELEASE_URL="https://github.com/${REPO}/releases/download/v${VERSION}"
DEST="${PREFIX}/${VERSION}"
CLI="${DEST}/bin/craft-anything-cli"
WRAPPER="${BIN_DIR}/craft-anything-cli"

say "Craft Anything ${VERSION} para Android aarch64"
say "  destino: ${DEST}"
say "  comando: ${WRAPPER}"

if [ "$DRY_RUN" -eq 1 ]; then
  [ -n "$RUNNER" ] && say "  glibc-runner: ${RUNNER}"
  say "Plan: descargar ${TARBALL}, verificar SHA-256 y extraer."
  exit 0
fi

if [ "$FORCE" -eq 0 ] && [ -x "$CLI" ]; then
  if "$WRAPPER" --version >/dev/null 2>&1; then
    say "Ya está instalada y funciona: $("$WRAPPER" --version)"
    say "Usa --force para reinstalar."
    install_autostart
    exit 0
  fi
fi

# --- Dependencias de descarga --------------------------------------------------

if [ -z "$ARCHIVE" ]; then
  if command -v curl >/dev/null 2>&1; then
    # --http1.1 evita reinicios de HTTP/2 en redes móviles. El bucle reintenta
    # cortes de conexión y reanuda con -C - en vez de empezar de cero.
    fetch() {
      _tries=0
      while [ "$_tries" -lt 6 ]; do
        if curl -fL --http1.1 --connect-timeout 30 --progress-bar \
            -C - -o "$2" "$1"; then
          return 0
        fi
        _tries=$((_tries + 1))
        [ "$_tries" -lt 6 ] || break
        printf 'reintentando descarga (%s/5)…\n' "$_tries" >&2
        sleep 3
      done
      return 1
    }
  elif command -v wget >/dev/null 2>&1; then
    fetch() { wget -c -O "$2" "$1"; }
  else
    die "falta curl o wget para descargar el release"
  fi
else
  [ -f "$ARCHIVE" ] || die "no existe el archivo: $ARCHIVE"
fi

WORK="$(mktemp -d "${TMPDIR:-/tmp}/craft-anything-install.XXXXXX")" || die "no se pudo crear un directorio temporal"
cleanup() { rm -rf "$WORK"; }
trap cleanup EXIT INT TERM

# --- Verificación --------------------------------------------------------------

if [ -n "$ARCHIVE" ]; then
  cp "$ARCHIVE" "$WORK/$TARBALL"
else
  say "Descargando ${TARBALL} (unos 64 MB)…"
  fetch "${RELEASE_URL}/${TARBALL}" "$WORK/$TARBALL" || die "falló la descarga del release"
fi

if [ -z "$SUMS" ]; then
  SUMS="$WORK/SHA256SUMS.txt"
  say "Descargando SHA256SUMS.txt…"
  fetch "${RELEASE_URL}/SHA256SUMS.txt" "$SUMS" || die "falló la descarga de SHA256SUMS.txt"
fi
[ -f "$SUMS" ] || die "no existe el archivo de sumas: $SUMS"

EXPECTED="$(awk -v f="$TARBALL" '$2 == f { print $1 }' "$SUMS" | head -n 1)"
[ -n "$EXPECTED" ] || die "SHA256SUMS.txt no contiene ${TARBALL}"

ACTUAL="$(sha256sum "$WORK/$TARBALL" | awk '{ print $1 }')"
if [ "$EXPECTED" != "$ACTUAL" ]; then
  die "el SHA-256 no coincide:
  esperado: ${EXPECTED}
  obtenido: ${ACTUAL}"
fi
say "SHA-256 verificado."

# --- Extracción ----------------------------------------------------------------

mkdir -p "$PREFIX"
STAGE="$WORK/stage"
mkdir -p "$STAGE"
tar -xzf "$WORK/$TARBALL" -C "$STAGE" || die "no se pudo extraer el tar.gz"
EXTRACTED="$STAGE/craft-anything-${VERSION}-linux-aarch64"
[ -f "$EXTRACTED/bin/craft-anything-cli" ] || die "el paquete no trae bin/craft-anything-cli"

rm -rf "$DEST"
mkdir -p "$DEST"
cp -R "$EXTRACTED"/. "$DEST"/
chmod +x "$DEST/bin/craft-anything-cli"

# --- Comando -------------------------------------------------------------------

mkdir -p "$BIN_DIR"
cat > "$WRAPPER" <<EOF
#!/system/bin/sh
exec "${RUNNER}" "${CLI}" "\$@"
EOF
chmod 755 "$WRAPPER"

# --- Verificación final --------------------------------------------------------

FOUND="$("$WRAPPER" --version 2>&1)" || die "el CLI instalado no arranca:
${FOUND}"
say "Instalado: ${FOUND}"

case ":${PATH:-}:" in
  *":${BIN_DIR}:"*) ;;
  *)
    say ""
    say "Añade el comando a tu PATH:"
    say "  export PATH=\"${BIN_DIR}:\$PATH\""
    ;;
esac

install_autostart

say ""
say "Siguiente paso:"
say "  craft-anything-cli doctor"
say "  craft-anything-bridge status   # o: node ~/extensions/craft-anything/bridge/server.mjs"
say "  craft-anything-cli mcp --help"
