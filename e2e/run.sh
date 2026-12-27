#!/usr/bin/env bash
# Boots the full stack with an internal CA on https://localhost and runs the browser e2e, or with
# `load [players] [seconds]` the pressure test. Tears down after.
set -euo pipefail
cd "$(dirname "$0")/.."
EXTRA=(); [[ -n "${EXTRA_CA:-}" ]] && EXTRA=(--secret "id=extra_ca,src=$EXTRA_CA")
docker build -q ${EXTRA[@]+"${EXTRA[@]}"} -t isec-camera-control:local control >/dev/null
trap 'docker compose --env-file e2e/.env.test -p isec-e2e down -v >/dev/null 2>&1' EXIT
# GitHub's machines sometimes hold port 443 for a moment. Say what does, and try again.
for try in 1 2 3; do
  docker compose --env-file e2e/.env.test -p isec-e2e up -d --no-build && break
  (( try < 3 )) || exit 1
  sudo -n ss -tanp '( sport = :443 or sport = :80 )' || true
  sleep 5
done
sleep 4
if [[ ${1:-} == load ]]; then node e2e/load.mjs "${@:2}"; else node e2e/stack.e2e.cjs; fi
