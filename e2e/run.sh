#!/usr/bin/env bash
# Boots the full stack with an internal CA on https://localhost and runs the browser e2e. Tears down after.
set -euo pipefail
cd "$(dirname "$0")/.."
EXTRA=(); [[ -n "${EXTRA_CA:-}" ]] && EXTRA=(--secret "id=extra_ca,src=$EXTRA_CA")
docker build -q ${EXTRA[@]+"${EXTRA[@]}"} -t isec-camera-control:local control >/dev/null
docker compose --env-file e2e/.env.test -p isec-e2e up -d --no-build
trap 'docker compose --env-file e2e/.env.test -p isec-e2e down -v >/dev/null 2>&1' EXIT
sleep 4
node e2e/stack.e2e.cjs
