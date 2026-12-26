#!/usr/bin/env bash
# Host firewall. NOTE: Docker-published ports bypass UFW, so docker-compose.yml publishes ONLY 80, 443 and 3478.
set -euo pipefail
ufw default deny incoming
ufw default allow outgoing
ufw limit 22/tcp comment 'ssh (rate limited)'
ufw allow 80/tcp comment 'acme + https redirect'
ufw allow 443/tcp comment 'https + turn'
ufw allow 443/udp comment 'turn'
ufw allow 3478/udp comment 'stun + turn'
ufw allow 3478/tcp comment 'turn'
ufw --force enable
ufw status verbose
