#!/usr/bin/env bash
# Host firewall. NOTE: Docker-published ports bypass UFW, so docker-compose.yml publishes ONLY 80, 443, 3478, 8189.
set -euo pipefail
ufw default deny incoming
ufw default allow outgoing
ufw limit 22/tcp comment 'ssh (rate limited)'
ufw allow 80/tcp comment 'acme + https redirect'
ufw allow 443/tcp comment 'https'
ufw allow 443/udp comment 'http/3'
ufw allow 3478/udp comment 'stun (direct delivery)'
ufw allow 8189/udp comment 'webrtc media'
ufw allow 8189/tcp comment 'webrtc media (tcp fallback)'
ufw --force enable
ufw status verbose
