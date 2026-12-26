#!/usr/bin/env bash
# Run once on the server, as root: lets admins update the server from Settings, and installs new versions by itself.
set -euo pipefail
[[ $EUID -eq 0 ]] || { echo "Run this with sudo." >&2; exit 1; }
cd "$(dirname "$(readlink -f "$0")")/.."
ROOT=$PWD
[[ -f .env ]] || { echo "No .env here. Run deploy/init.sh first." >&2; exit 1; }
[[ $ROOT != *[[:space:]%]* ]] || { echo "The folder's path can't contain spaces or percent signs." >&2; exit 1; }
install -d -m 755 run run/status
install -d -m 700 -o 1000 -g 1000 run/request          # the web server's user
[[ -f run/status/auto ]] || echo on > run/status/auto

command -v gpg >/dev/null || { echo "Backups need gpg. Run: apt install gpg" >&2; exit 1; }

cat > /etc/systemd/system/isec-camera-updater.service <<UNIT
[Unit]
Description=ISEC Camera: requests from Settings, and updates
After=docker.service network-online.target
Wants=network-online.target
StartLimitIntervalSec=0
[Service]
Type=oneshot
Environment=HOME=/root
ExecStart=/bin/bash $ROOT/deploy/updater.sh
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
