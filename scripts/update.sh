#!/usr/bin/env bash
# Actualización idempotente de La Bruta: dependencias, typecheck, build, reinicio del panel
# y comprobación de salud. No toca .env, data/ ni ejecuta combates reales.
#
# Uso: bash scripts/update.sh [--backup] [--no-restart] [--help]
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DO_BACKUP=0
DO_RESTART=1

for arg in "$@"; do
  case "$arg" in
    --backup) DO_BACKUP=1 ;;
    --no-restart) DO_RESTART=0 ;;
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

log() { printf '\033[1;34m[update]\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[update]\033[0m %s\n' "$*" >&2; }

NODE_BIN="${NODE_BIN:-}"
if [ -z "$NODE_BIN" ]; then
  if command -v node >/dev/null 2>&1; then NODE_BIN="$(command -v node)"; elif [ -x "$HOME/.local/opt/node/bin/node" ]; then NODE_BIN="$HOME/.local/opt/node/bin/node"; fi
fi
if [ -z "$NODE_BIN" ] || [ ! -x "$NODE_BIN" ]; then
  echo "No se encontró Node.js (>=22). Exporta NODE_BIN=/ruta/a/node" >&2
  exit 1
fi
export PATH="$(dirname "$NODE_BIN"):$PATH"
cd "$APP_DIR"
log "Actualizando $APP_DIR con Node $("$NODE_BIN" -v)"

if [ "$DO_BACKUP" -eq 1 ]; then
  if [ -f "dist/web/server.js" ]; then
    log "Creando copia de seguridad previa de data/…"
    "$NODE_BIN" scripts/backup.mjs --dir "$APP_DIR/backups" --data "$APP_DIR/data" --keep 14 || warn "No se pudo crear el backup previo; se continúa."
  fi
fi

log "Instalando dependencias (npm ci)…"
npm ci --no-audit --no-fund

log "Typecheck…"
npm run typecheck

log "Build…"
npm run build

if [ "$DO_RESTART" -eq 1 ] && command -v systemctl >/dev/null 2>&1 && systemctl list-unit-files 2>/dev/null | grep -q '^labruta-web\.service'; then
  log "Reiniciando labruta-web.service…"
  sudo systemctl restart labruta-web.service || systemctl restart labruta-web.service || warn "No se pudo reiniciar el servicio (¿permisos?)."
else
  warn "No se reinicia el servicio (--no-restart o unidad no instalada)."
fi

if [ -f .env ]; then
  HOST="$(grep -E '^WEB_HOST=' .env | tail -1 | cut -d= -f2 | tr -d '[:space:]')"
  PORT="$(grep -E '^WEB_PORT=' .env | tail -1 | cut -d= -f2 | tr -d '[:space:]')"
else
  HOST=""
  PORT=""
fi
HOST="${HOST:-127.0.0.1}"
PORT="${PORT:-3000}"
HEALTH_OK=0
for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do
  if curl -fsS "http://$HOST:$PORT/api/health" >/dev/null 2>&1; then
    HEALTH_OK=1
    break
  fi
  sleep 1
done
if [ "$HEALTH_OK" -eq 1 ]; then
  log "Salud OK en http://$HOST:$PORT/api/health"
else
  warn "El panel no responde tras la actualización; revisa: journalctl -u labruta-web.service -n 80 --no-pager"
fi
if [ "$DO_RESTART" -eq 1 ]; then
  systemctl --no-pager --lines=0 status labruta-web.service 2>/dev/null || true
fi
log "Actualización completada. No se ha ejecutado ningún combate real."
