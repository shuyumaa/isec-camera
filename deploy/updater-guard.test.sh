#!/usr/bin/env bash
# Exercises the root ownership boundary used by updater-guard.sh. Run as root; no service is installed.
set -uo pipefail
[[ $EUID -eq 0 ]] || { echo "Run this test with sudo." >&2; exit 1; }
command -v getfacl >/dev/null && command -v setfacl >/dev/null || { echo "This test needs the acl package." >&2; exit 1; }
# Start with a trusted baseline even on CI hosts that default to group writes.
umask 022
HERE=$(cd "$(dirname "$0")" && pwd); T=$(mktemp -d /root/isec-camera-guard.XXXXXX); trap 'rm -rf "$T"' EXIT
ROOT=$T/checkout; mkdir -p "$ROOT"/{.git,control,deploy,run/status}; touch "$ROOT"/{.env,docker-compose.yml} "$ROOT/.git/config" "$ROOT/deploy/updater.sh"
install -d -o 1000 -g 1000 -m 700 "$ROOT/run/request"
install -o 1000 -g 1000 -m 600 /dev/null "$ROOT/run/request/action"

fails=0
check() { ( source "$HERE/updater-guard.sh"; assert_safe_checkout "$ROOT" ); }
pass() { local title=$1; if check >/dev/null 2>&1; then echo "ok   $title"; else echo "FAIL $title"; fails=$((fails + 1)); fi; }
reject() { local title=$1; if check >/dev/null 2>&1; then echo "FAIL $title"; fails=$((fails + 1)); else echo "ok   $title"; fi; }

pass "accepts a root-owned checkout and the UID 1000 request channel"
chown 1000:1000 "$ROOT/deploy/updater.sh"; reject "rejects a non-root-owned updater"; chown 0:0 "$ROOT/deploy/updater.sh"
chmod g+w "$ROOT/.git/config"; reject "rejects group-writable Git metadata"; chmod g-w "$ROOT/.git/config"
chmod o+w "$ROOT/docker-compose.yml"; reject "rejects a world-writable Compose file"; chmod o-w "$ROOT/docker-compose.yml"
chmod g+w "$T"; reject "rejects a writable checkout parent"; chmod g-w "$T"
ln -s /tmp "$ROOT/control/outside"; reject "rejects a link outside the trusted tree"; rm "$ROOT/control/outside"
ln -s control "$ROOT/inside"; pass "accepts an internal link to checked content"; rm "$ROOT/inside"
setfacl -m d:u:1000:rwx "$ROOT/control"; reject "rejects a default ACL that grants future writes"; setfacl -k "$ROOT/control"
chmod 750 "$ROOT/run/request"; reject "rejects a broadened request channel"; chmod 700 "$ROOT/run/request"
pass "accepts the restored checkout"
chown 0:0 "$ROOT/run/request"; chmod 755 "$ROOT/run/request"
reject "runtime rejects a request directory that has not been set up"
( source "$HERE/updater-guard.sh"; assert_safe_checkout "$ROOT" install ) || exit 1
echo "ok   installer accepts the initial root-owned Compose mount"
exit "$fails"
