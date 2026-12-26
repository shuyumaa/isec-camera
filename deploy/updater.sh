#!/usr/bin/env bash
# Runs as root on the server, from systemd: every two minutes, and at once when an admin asks in Settings.
# Installs new versions from GitHub, and goes back to the old one if the new one doesn't start. It follows the branch
# `release`, which GitHub moves up to main once the tests have passed (.github/workflows/test.yml). Backs up once a day
# and before each update (backup.sh).
#
# The web server can't reach Docker. It may only leave one word in run/request/action, so treat that file as hostile.
# run/status/ is ours, and read-only to the web server.
set -uo pipefail
main() {
  cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/.." || exit 1
  export HOME="${HOME:-/root}"; umask 022
  local S=run/status request="" word old new why unsaved=""
  mkdir -p "$S"

  if [[ -e run/request/action || -L run/request/action ]]; then
    if [[ -f run/request/action && ! -L run/request/action ]]; then word=$(timeout 2 head -c 16 run/request/action 2>/dev/null | tr -d '\0\n'); fi
    rm -rf -- run/request/action
    case "${word:-}" in update|restart|logs|auto-on|auto-off) request=$word ;; esac
  fi
  case "$request" in
    auto-on) echo on > "$S/auto" ;;
    auto-off) echo off > "$S/auto" ;;
    restart) say installing "Restarting…"; if docker compose restart >/dev/null 2>&1 && healthy; then say "" "Restarted."; else say "" "The restart failed. Look at the logs."; fi ;;
    logs) docker compose logs --no-color --tail 200 2>&1 | tail -c 60000 > "$S/.logs"; mv "$S/.logs" "$S/logs" ;;
  esac
  if [[ -z $(find backups -maxdepth 1 -name '*.tar.gpg' -mmin -1440 2>/dev/null) ]]; then backup daily || say "" "$why"
  elif [[ $(cat "$S/message" 2>/dev/null) == "The backup failed"* ]]; then say "" ""; fi
  state

  if [[ $(git rev-parse --abbrev-ref HEAD) != main ]]; then say "" "This server isn't on the main branch, so it doesn't update."; return; fi
  if ! why=$(LC_ALL=C timeout 60 git fetch -q origin +refs/heads/release:refs/remotes/origin/release 2>&1); then
    if [[ $why == *"couldn't find remote ref"* ]]; then say "" "No tested version on GitHub yet."; else say "" "Couldn't reach GitHub to look for updates."; fi
    return
  fi
  [[ $(cat "$S/message" 2>/dev/null) =~ ^("Couldn't reach GitHub"|"No tested version") ]] && say "" ""
  git log --no-merges --format=%s HEAD..origin/release | head -n 30 > "$S/.changes"; mv "$S/.changes" "$S/changes"
  old=$(git rev-parse HEAD); new=$(git rev-parse origin/release)
  if git merge-base --is-ancestor "$new" "$old"; then [[ $request == update ]] && say "" "Already up to date."; state; return; fi
  if [[ $request != update ]]; then
    [[ $(cat "$S/auto" 2>/dev/null) == on ]] || return
    [[ $(cat "$S/skip" 2>/dev/null) == "$new" ]] && return      # it failed before
    [[ $(health) == busy ]] && return                            # a camera is live, or a match is near
  fi

  say installing "Installing the update…"
  if ! backup update; then
    [[ $request == update ]] || { say "" "$why"; return; }
    unsaved=", without a backup: ${why#*: }"                    # it may be what puts the server right
  fi
  if ! git merge -q --ff-only origin/release >/dev/null 2>&1; then say "" "The update doesn't apply, because files were changed on the server."; echo "$new" > "$S/skip"; return; fi
  if start "$old" "$new"; then
    rm -f "$S/skip"; : > "$S/changes"; date +%s > "$S/updated"
    docker image prune -f --filter label=net.isec.camera >/dev/null 2>&1
    say "" "Updated${unsaved:-.}"
  else
    echo "$new" > "$S/skip"
    if git reset -q --keep "$old" && start "$new" "$old"; then why="The previous version is running again."; else why="Going back failed too. Look at the logs."; fi
    say "" "The update didn't start. $why"
  fi
}

# start <from> <to>: builds and starts what is checked out
start() {
  local part
  docker compose build -q control >/dev/null 2>&1 && docker compose up -d --remove-orphans >/dev/null 2>&1 || return 1
  # A changed file behind a bind mount is only seen by a new container.
  for part in caddy:addy front:front; do
    git diff --name-only "$1" "$2" | grep -q "^deploy/.*${part#*:}" && docker compose config --services 2>/dev/null | grep -qx "${part%:*}" || continue
    docker compose up -d --force-recreate --no-deps "${part%:*}" >/dev/null 2>&1 || return 1
  done
  healthy
}
backup() { why=$(bash deploy/backup.sh "$1" 2>&1 >/dev/null | tail -n 1) || { why=${why:-The backup failed.}; return 1; }; }   # pipefail: the status is the script's
health() { timeout 10 docker compose exec -T control wget -qO- http://127.0.0.1:3000/healthz 2>/dev/null | head -c 16; }   # it could answer without end
# The rest too: without the front, for one, nobody reaches the website.
running() { ! docker compose config --services 2>/dev/null | grep -vxFf <(docker compose ps --services --status running 2>/dev/null) | grep -q .; }
healthy() { local i; for i in $(seq "${TRIES:-30}"); do [[ $(health) =~ ^(free|busy)$ ]] && running && return 0; sleep "${PAUSE:-2}"; done; return 1; }

say() { echo "$2" > run/status/message; state "$1"; }
state() {
  { echo "seen=$(date +%s)"; echo "phase=${1:-}"; echo "auto=$(cat run/status/auto 2>/dev/null || echo off)"
    echo "message=$(cat run/status/message 2>/dev/null)"; echo "version=$(git rev-parse --short HEAD)"; echo "updated=$(cat run/status/updated 2>/dev/null)"
    echo "backup=$(find backups -maxdepth 1 -name '*.tar.gpg' -printf '%T@\n' 2>/dev/null | sort -n | tail -n 1 | cut -d. -f1)"
    echo "disk=$(df --output=pcent . | tail -n 1 | tr -d ' ')"; } > run/status/.state
  mv run/status/.state run/status/state
}
# Read whole before it runs, because an update replaces this file.
main "$@"; exit
