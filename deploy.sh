#!/usr/bin/env bash
# Build the frontend + server binary and restart the systemd service.
# Safe to re-run; the binary is swapped near-atomically so a running instance
# is only replaced once the new build succeeds.
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SERVICE="${SERVICE:-traveled}"
BIN="$REPO/server/traveled"

log() { printf '\033[1;36m==>\033[0m %s\n' "$*"; }

log "Building frontend (client/dist)"
cd "$REPO/client"
npm ci
npm run build

log "Building server binary"
cd "$REPO/server"
# Build to a temp path, then mv over the old binary — mv is atomic within a
# filesystem, so systemd never sees a half-written executable.
go build -o "$BIN.new" .
mv -f "$BIN.new" "$BIN"

if systemctl list-unit-files "$SERVICE.service" >/dev/null 2>&1 \
   && systemctl cat "$SERVICE.service" >/dev/null 2>&1; then
  log "Restarting $SERVICE.service"
  sudo systemctl restart "$SERVICE"
  sleep 1
  systemctl --no-pager --lines=0 status "$SERVICE" || true

  PORT="$(systemctl show -p Environment "$SERVICE" | grep -oE 'PORT=[0-9]+' | cut -d= -f2 || true)"
  PORT="${PORT:-9137}"
  log "Health check on :$PORT"
  curl -fsS "http://127.0.0.1:$PORT/api/health" && echo
else
  log "Service '$SERVICE' not installed yet — install it once with:"
  cat <<EOF
    sudo cp $REPO/deploy/traveled.service /etc/systemd/system/$SERVICE.service
    sudo systemctl daemon-reload
    sudo systemctl enable --now $SERVICE
EOF
fi

log "Done."
