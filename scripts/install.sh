#!/usr/bin/env bash
# Instalación idempotente de La Bruta (bot + panel web) en la VM Ubuntu.
# - Instala dependencias npm (si faltan), Chromium de Playwright y compila TypeScript.
# - Crea .env desde .env.example (modo 0600) y genera WEB_ADMIN_TOKEN si está vacío.
# - Crea data/, backups/, certs/ y logs/ con permisos privados.
# - Instala/actualiza labruta-web.service (systemd de sistema) y el timer de backups (usuario).
# No ejecuta combates reales ni activa mybrute-bot.timer.
#
# Uso: bash scripts/install.sh [--skip-browser] [--no-systemd] [--no-backup-timer] [--help]
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SKIP_BROWSER=0
SKIP_SYSTEMD=0
WITH_BACKUP=1

for arg in "$@"; do
  case "$arg" in
    --skip-browser) SKIP_BROWSER=1 ;;
    --no-systemd) SKIP_SYSTEMD=1 ;;
    --no-backup-timer) WITH_BACKUP=0 ;;
    -h | --help)
      awk 'NR > 1 { if ($0 ~ /^#/) { sub(/^# ?/, ""); print } else exit }' "$0"
      exit 0
      ;;
    *)
      echo "Opción desconocida: $arg (usa --help)" >&2
      exit 2
      ;;
  esac
done

log() { printf '\033[1;34m[install]\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[install]\033[0m %s\n' "$*" >&2; }

# --- Node ---------------------------------------------------------------------
NODE_BIN="${NODE_BIN:-}"
if [ -z "$NODE_BIN" ]; then
  if command -v node >/dev/null 2>&1; then NODE_BIN="$(command -v node)"; elif [ -x "$HOME/.local/opt/node/bin/node" ]; then NODE_BIN="$HOME/.local/opt/node/bin/node"; fi
fi
if [ -z "$NODE_BIN" ] || [ ! -x "$NODE_BIN" ]; then
  echo "No se encontró Node.js (>=22). Instálalo o exporta NODE_BIN=/ruta/a/node" >&2
  exit 1
fi
NODE_MAJOR="$("$NODE_BIN" -p 'Number(process.versions.node.split(".")[0])')"
if [ "$NODE_MAJOR" -lt 22 ]; then
  echo "Node.js >=22 requerido (actual: $("$NODE_BIN" -v))" >&2
  exit 1
fi
export PATH="$(dirname "$NODE_BIN"):$PATH"
cd "$APP_DIR"
log "Proyecto: $APP_DIR · Node $("$NODE_BIN" -v)"

# --- Dependencias y build -----------------------------------------------------
if [ -d node_modules ] && [ -f node_modules/.package-lock.json ]; then
  log "Dependencias npm ya instaladas; se sincronizan con package-lock (npm ci)."
fi
npm ci --no-audit --no-fund
if [ "$SKIP_BROWSER" -eq 0 ]; then
  log "Instalando Chromium de Playwright (se omite si ya está)."
  npx playwright install chromium
fi
log "Compilando TypeScript (npm run build)."
npm run build

# --- .env y directorios -------------------------------------------------------
if [ ! -f .env ]; then
  cp .env.example .env
  chmod 600 .env
  log "Creado .env desde .env.example (modo 0600)."
fi
if grep -q '^WEB_ADMIN_TOKEN=[[:space:]]*$' .env; then
  if command -v openssl >/dev/null 2>&1; then
    NEW_TOKEN="$(openssl rand -hex 24)"
  else
    NEW_TOKEN="$("$NODE_BIN" -e "console.log(require('node:crypto').randomBytes(24).toString('hex'))")"
  fi
  "$NODE_BIN" -e '
    const fs = require("node:fs");
    const file = ".env";
    const text = fs.readFileSync(file, "utf8");
    const next = text.replace(/^WEB_ADMIN_TOKEN=[ \t]*$/m, "WEB_ADMIN_TOKEN=" + process.argv[1]);
    fs.writeFileSync(file, next, { mode: 0o600 });
  ' "$NEW_TOKEN"
  chmod 600 .env
  log "Generado WEB_ADMIN_TOKEN en .env (no se muestra en pantalla)."
fi
mkdir -p data backups certs logs
chmod 700 data backups certs logs 2>/dev/null || true

# --- Servicio systemd del panel ----------------------------------------------
if [ "$SKIP_SYSTEMD" -eq 0 ] && command -v systemctl >/dev/null 2>&1; then
  UNIT_NAME="labruta-web.service"
  UNIT_TARGET="/etc/systemd/system/$UNIT_NAME"
  RUN_USER="${SUDO_USER:-$USER}"
  UNIT_TMP="$(mktemp)"
  cat > "$UNIT_TMP" <<EOF
[Unit]
Description=La Bruta - Panel web de gestion y monitorizacion
Wants=network-online.target
After=network-online.target

[Service]
Type=simple
User=$RUN_USER
Group=$RUN_USER
WorkingDirectory=$APP_DIR
Environment=PATH=$(dirname "$NODE_BIN"):/usr/local/bin:/usr/bin:/bin
Environment=NODE_ENV=production
ExecStart=$NODE_BIN $APP_DIR/dist/web/server.js
Restart=on-failure
RestartSec=5
TimeoutStopSec=10

[Install]
WantedBy=multi-user.target
EOF
  UNIT_CHANGED=0
  if ! cmp -s "$UNIT_TMP" "$UNIT_TARGET" 2>/dev/null; then
    log "Instalando $UNIT_TARGET"
    sudo install -m 644 "$UNIT_TMP" "$UNIT_TARGET"
    sudo systemctl daemon-reload
    UNIT_CHANGED=1
  else
    log "$UNIT_NAME ya está actualizado."
  fi
  rm -f "$UNIT_TMP"
  sudo systemctl enable "$UNIT_NAME" >/dev/null 2>&1 || true
  if [ "$UNIT_CHANGED" -eq 1 ]; then
    sudo systemctl restart "$UNIT_NAME"
  else
    sudo systemctl start "$UNIT_NAME"
  fi
  log "Servicio $UNIT_NAME activo: $(systemctl is-active "$UNIT_NAME" || true)"
else
  warn "Se omite la instalación del servicio systemd (--no-systemd o systemctl no disponible)."
fi

# --- Timer de backups (unidad de usuario) ------------------------------------
if [ "$WITH_BACKUP" -eq 1 ] && command -v systemctl >/dev/null 2>&1; then
  USER_UNIT_DIR="$HOME/.config/systemd/user"
  mkdir -p "$USER_UNIT_DIR"
  BACKUP_UNIT_CHANGED=0
  SVC_TMP="$(mktemp)"
  cat > "$SVC_TMP" <<EOF
[Unit]
Description=La Bruta - copia de seguridad de datos (state.json, accounts.json, schedule.json, jobs.json, audit.jsonl)
After=network-online.target

[Service]
Type=oneshot
WorkingDirectory=$APP_DIR
Environment=PATH=$(dirname "$NODE_BIN"):/usr/local/bin:/usr/bin:/bin
ExecStart=$NODE_BIN $APP_DIR/scripts/backup.mjs --dir $APP_DIR/backups --data $APP_DIR/data --keep 14
Nice=10
EOF
  TIMER_TMP="$(mktemp)"
  cat > "$TIMER_TMP" <<'EOF'
[Unit]
Description=La Bruta - backup diario de datos del panel y del bot

[Timer]
OnCalendar=*-*-* 03:15:00 UTC
Persistent=true
Unit=labruta-backup.service

[Install]
WantedBy=timers.target
EOF
  if ! cmp -s "$SVC_TMP" "$USER_UNIT_DIR/labruta-backup.service" 2>/dev/null; then
    install -m 644 "$SVC_TMP" "$USER_UNIT_DIR/labruta-backup.service"
    BACKUP_UNIT_CHANGED=1
  fi
  if ! cmp -s "$TIMER_TMP" "$USER_UNIT_DIR/labruta-backup.timer" 2>/dev/null; then
    install -m 644 "$TIMER_TMP" "$USER_UNIT_DIR/labruta-backup.timer"
    BACKUP_UNIT_CHANGED=1
  fi
  rm -f "$SVC_TMP" "$TIMER_TMP"
  if [ "$BACKUP_UNIT_CHANGED" -eq 1 ]; then
    log "Instaladas unidades de usuario labruta-backup.service/.timer"
    systemctl --user daemon-reload || warn "No se pudo recargar systemd --user (¿falta sesión D-Bus?)."
  fi
  systemctl --user enable --now labruta-backup.timer >/dev/null 2>&1 || warn "No se pudo activar labruta-backup.timer (ejecuta: systemctl --user enable --now labruta-backup.timer)."
  if [ "$(loginctl show-user "$USER" -p Linger --value 2>/dev/null || true)" != "yes" ]; then
    loginctl enable-linger "$USER" >/dev/null 2>&1 || sudo loginctl enable-linger "$USER" >/dev/null 2>&1 || warn "No se pudo activar linger; los timers de usuario se detendrán al cerrar sesión."
  fi
fi

# --- Comprobación final -------------------------------------------------------
HOST="$(grep -E '^WEB_HOST=' .env | tail -1 | cut -d= -f2 | tr -d '[:space:]')"
PORT="$(grep -E '^WEB_PORT=' .env | tail -1 | cut -d= -f2 | tr -d '[:space:]')"
HOST="${HOST:-127.0.0.1}"
PORT="${PORT:-3000}"
HEALTH_OK=0
for _ in 1 2 3 4 5 6 7 8 9 10; do
  if curl -fsS "http://$HOST:$PORT/api/health" >/dev/null 2>&1; then
    HEALTH_OK=1
    break
  fi
  sleep 1
done
if [ "$HEALTH_OK" -eq 1 ]; then
  log "Panel respondiendo en http://$HOST:$PORT/api/health"
else
  warn "El panel aún no responde en http://$HOST:$PORT (revisa: systemctl status labruta-web.service)."
fi
log "Instalación completada. Token de acceso: variable WEB_ADMIN_TOKEN en $APP_DIR/.env (no se imprime)."
log "Para HTTPS con proxy inverso usa config/nginx/labruta.conf.example y WEB_TRUST_PROXY=true (ver README §16)."
