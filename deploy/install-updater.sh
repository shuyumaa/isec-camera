#!/usr/bin/env bash
# Run once on the server, as root: lets admins update the server from Settings, and installs new versions by itself.
set -euo pipefail
[[ $EUID -eq 0 ]] || { echo "Run this with sudo." >&2; exit 1; }
cd "$(dirname "$(readlink -f "$0")")/.."
ROOT=$(pwd -P)
[[ -f .env ]] || { echo "No .env here. Run deploy/init.sh first." >&2; exit 1; }
[[ $ROOT =~ ^/[A-Za-z0-9._/-]+$ ]] || { echo "The folder's path may use only letters, numbers, '.', '_' and '-'." >&2; exit 1; }

command -v gpg >/dev/null || { echo "Backups need gpg. Run: apt install gpg" >&2; exit 1; }
command -v getfacl >/dev/null || { echo "Safe updates need getfacl. Run: apt install acl" >&2; exit 1; }
# The installed copy performs this check before every service invocation. Check before copying it, too.
source "$ROOT/deploy/updater-guard.sh"
assert_safe_checkout "$ROOT" install

install -d -m 755 run run/status
install -d -m 700 -o 1000 -g 1000 run/request          # the web server's user
[[ -f run/status/auto ]] || echo on > run/status/auto
assert_safe_checkout "$ROOT"

install -D -o root -g root -m 755 deploy/updater-guard.sh /usr/local/libexec/isec-camera/updater-guard
install -d -o root -g root -m 755 /etc/isec-camera
umask 077
printf '%s\n' "$ROOT" > /etc/isec-camera/updater-root
chown root:root /etc/isec-camera/updater-root
chmod 600 /etc/isec-camera/updater-root

cat > /etc/systemd/system/isec-camera-updater.service <<UNIT
[Unit]
Description=ISEC Camera: requests from Settings, and updates
After=docker.service network-online.target
Wants=network-online.target
StartLimitIntervalSec=0
[Service]
Type=oneshot
Environment=HOME=/root
ExecStart=/usr/local/libexec/isec-camera/updater-guard
TimeoutStartSec=20min
MemoryMax=1G
UNIT
cat > /etc/systemd/system/isec-camera-updater.timer <<UNIT
[Unit]
Description=ISEC Camera: look for updates
[Timer]
OnBootSec=1min
OnUnitInactiveSec=2min
[Install]
WantedBy=timers.target
UNIT
cat > /etc/systemd/system/isec-camera-updater.path <<UNIT
[Unit]
Description=ISEC Camera: requests from Settings
[Path]
PathExists=$ROOT/run/request/action
[Install]
WantedBy=paths.target
UNIT
systemctl daemon-reload
echo "Building and starting the current version…"
docker compose up -d --build --remove-orphans
docker compose up -d --force-recreate --no-deps caddy front   # they only see changed settings in a new container
systemctl enable -q --now isec-camera-updater.timer isec-camera-updater.path
systemctl start isec-camera-updater.service || true
echo "Done. Open Settings on the camera site to update, restart or read the logs."
echo "Backups go to $ROOT/backups once a day. Save their key in your password manager: sudo cat $ROOT/.backup-key"
