#!/usr/bin/env bash
# Reconstruye la imagen Podman de la rama actual y reinicia el panel aislado (labruta-deepseek).
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
IMAGE="${IMAGE:-localhost/labruta-deepseek:deepseek}"
SERVICE="${SERVICE:-labruta-deepseek.service}"

podman build -t "$IMAGE" -f Dockerfile .
systemctl --user restart "$SERVICE"

HOST="$(grep -E '^WEB_HOST=' .env 2>/dev/null | tail -n 1 | cut -d= -f2 | tr -d '[:space:]' || true)"
PORT="$(grep -E '^WEB_PORT=' .env 2>/dev/null | tail -n 1 | cut -d= -f2 | tr -d '[:space:]' || true)"
PORT="${PORT:-3100}"
if [ -z "$HOST" ] || [ "$HOST" = "0.0.0.0" ]; then HOST="127.0.0.1"; fi

for _ in $(seq 1 30); do
  if curl -fsS "http://$HOST:$PORT/api/health" >/dev/null 2>&1; then
    echo "[podman] ok http://$HOST:$PORT (unidad $SERVICE)"
    exit 0
  fi
  sleep 1
done
echo "[podman] la unidad arrancó pero /api/health no respondió en 30s" >&2
systemctl --user --no-pager status "$SERVICE" >&2 || true
exit 1
