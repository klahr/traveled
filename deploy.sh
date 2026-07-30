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

# Gate the deploy on the test suites. The scoring rules carry invariants that are
# easy to break in a way nothing else notices (see client/src/lib/kri.test.ts and
# server/dataset_test.go), so a failure here must stop the deploy rather than ship
# a subtly wrong index. Skip with SKIP_TESTS=1 for an emergency rollout.
if [ "${SKIP_TESTS:-0}" != "1" ]; then
  # Lint first: rules-of-hooks catches conditional/post-early-return hooks, which
  # neither tsc nor the tests can see but which blank the page at runtime.
  log "Linting client"
  npm run lint
  log "Running client tests"
  npm test
else
  log "SKIPPING client lint + tests (SKIP_TESTS=1)"
fi

log "Building frontend bundle"
npm run build

log "Building server binary"
cd "$REPO/server"
if [ "${SKIP_TESTS:-0}" != "1" ]; then
  log "Running server tests"
  go test ./...
else
  log "SKIPPING server tests (SKIP_TESTS=1)"
fi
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
