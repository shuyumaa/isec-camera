#!/usr/bin/env bash
# Tests updater.sh with real git repositories and a stand-in for Docker. No root needed.
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd); T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@example.test GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@example.test HOME=$T TRIES=1 PAUSE=0
fails=0; ok() { if eval "$2"; then echo "ok   $1"; else echo "FAIL $1"; fails=$((fails + 1)); cat "$T/server/run/status/state"; fi; }
mkdir "$T/bin"; export PATH="$T/bin:$PATH" T
cat > "$T/bin/docker" <<'D'
#!/usr/bin/env bash
echo "$*" >> "$T/docker.log"
case "$*" in *"cli.js backup"*) [[ -e "$T/nobackup" ]] && { echo "disk full" >&2; exit 1; }; echo "a database" ;; *healthz*) grep -q broken "$T/server/app" && exit 1; [[ -e "$T/flood" ]] && { for i in {1..200}; do printf '%65536s' x || exit; echo "$i" > "$T/flood"; done; exit; }; cat "$T/health" ;; *logs*) echo "a log line" ;; *' ps '*) grep -vxF "$(cat "$T/down" 2>/dev/null)" "$T/services" ;; *--services*) cat "$T/services" ;; esac
D
chmod +x "$T/bin/docker"; echo free > "$T/health"; echo control > "$T/services"
git init -q -b main "$T/origin"; mkdir "$T/origin/deploy"; cp "$HERE/updater.sh" "$HERE/backup.sh" "$T/origin/deploy/"; echo one > "$T/origin/app"; printf 'run/\n.env\nbackups/\n.backup-key\n' > "$T/origin/.gitignore"
merge() { echo "$1" > "$T/origin/app"; git -C "$T/origin" add -A; git -C "$T/origin" commit -qm "$2"; }; passed() { git -C "$T/origin" branch -qf release main; }
push() { merge "$@"; passed; }
merge one first; git clone -q "$T/origin" "$T/server"; echo DATA_KEY=x > "$T/server/.env"; mkdir -p "$T/server/run/request" "$T/server/run/status"; echo on > "$T/server/run/status/auto"
run() { bash "$T/server/deploy/updater.sh"; }; ask() { echo "$1" > "$T/server/run/request/action"; run; }
state() { grep -q "$1" "$T/server/run/status/state"; }; app() { [[ $(cat "$T/server/app") == "$1" ]]; }; backups() { ls "$T/server/backups" 2>/dev/null | grep -c "^$1-"; }

run; ok "waits for a first tested version" 'app one && state "message=No tested version"'; passed
run; ok "reports in" 'state "auto=on" && state "version=$(git -C "$T/server" rev-parse --short HEAD)"'
ok "backs up once a day, and says when" '[[ $(backups daily) == 1 ]] && state "backup=1"'; run; ok "and not more often" '[[ $(backups daily) == 1 ]]'
touch -d "25 hours ago" "$T/server/backups/"*; run; ok "again the next day" '[[ $(backups daily) == 2 ]]'
merge untested "Not tested"; run; ok "leaves alone what hasn't passed the tests" 'app one && [[ ! -s "$T/server/run/status/changes" ]]'
ask update; ok "even when an admin asks" 'app one && state "message=Already up to date."'
git -C "$T/server" pull -q origin main; run; ask update; ok "a server ahead of the tested version stays where it is" 'app untested && state "message=Already up to date." && ! grep -q build "$T/docker.log"'
git -C "$T/server" reset -q --hard HEAD~1
push two "Second change"; echo busy > "$T/health"; run
ok "waits while a camera is live, and lists the change" 'app one && grep -qx "Second change" "$T/server/run/status/changes"'
ask update; ok "an admin can update anyway, with a backup first" 'app two && state "message=Updated." && [[ $(backups update) == 1 ]]'
echo free > "$T/health"; push three "Third"; run; ok "updates by itself when nobody is live" 'app three'
touch "$T/flood"; push flood "Flood"; run; ok "doesn't take in endless output from the web server" 'app three && [[ $(cat "$T/flood") -lt 5 ]]'; rm "$T/flood"
push broken "Bad"; run; ok "goes back when the new version doesn't start" 'app three && state "previous version is running"'
: > "$T/docker.log"; run; ok "doesn't try a bad version again" 'app three && ! grep -q build "$T/docker.log"'
push four "Fixed"; run; ok "installs the fix" 'app four'
ask auto-off; push five "Fifth"; run; ok "automatic updates can be turned off" 'app four && state "auto=off"'
echo 'caddy control' | tr ' ' '\n' > "$T/services"; echo 1 > "$T/origin/deploy/front.conf"; echo 1 > "$T/origin/deploy/Caddyfile"; : > "$T/docker.log"; push five "Files"; ask update
ok "makes a new container for a changed Caddyfile, but none for a service this version doesn't have" 'grep -q "no-deps caddy" "$T/docker.log" && ! grep -q "no-deps front" "$T/docker.log"'
echo front >> "$T/services"; echo 2 > "$T/origin/deploy/front.conf"; : > "$T/docker.log"; push four "Front"; ask update
ok "and for the front, when its settings change" '! grep -q "no-deps caddy" "$T/docker.log" && grep -q "no-deps front" "$T/docker.log"'
echo front > "$T/down"; push three "Front stops"; ask update; ok "goes back when any part of it doesn't run" 'app four'; rm "$T/down"
push five "Sixth"
ask logs; ok "fetches the logs" 'grep -q "a log line" "$T/server/run/status/logs"'
: > "$T/docker.log"; ask 'update; touch '"$T"'/owned'; ok "ignores anything but the known words" 'app four && [[ ! -e "$T/owned" && ! -e "$T/server/run/request/action" ]]'
echo update > "$T/word"; ln -s "$T/word" "$T/server/run/request/action"; run; ok "doesn't follow a link" 'app four && [[ -e "$T/word" ]]'
mkfifo "$T/server/run/request/action"; run; ok "isn't held up by a pipe" 'app four && [[ ! -e "$T/server/run/request/action" ]]'
echo local > "$T/server/app"; ask update; ok "keeps files changed on the server" 'app local && state "files were changed"'
git -C "$T/server" checkout -q app; push six "Seventh"; echo on > "$T/server/run/status/auto"; echo free > "$T/health"; touch "$T/nobackup"
run; ok "doesn't update by itself without a backup" '! app six && state "backup failed: disk full"'
ask update; ok "but does when an admin asks, and says so" 'app six && state "message=Updated, without a backup"'; rm "$T/nobackup"
exit $fails
