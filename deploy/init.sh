#!/usr/bin/env bash
# Creates .env with fresh random secrets. Safe to re-run: never overwrites an existing .env.
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ -e .env ]]; then echo ".env already exists; not touching it." >&2; exit 1; fi
read -rp "Domain [cam.isec.net.cn]: " DOMAIN; DOMAIN=${DOMAIN:-cam.isec.net.cn}
read -rp "Let's Encrypt email: " ACME_EMAIL
read -rp "Server public IP (for WebRTC ICE): " PUBLIC_HOST
umask 077
cat > .env <<ENV
DOMAIN=${DOMAIN}
ACME_EMAIL=${ACME_EMAIL}
PUBLIC_HOST=${PUBLIC_HOST}
HOOK_SECRET=$(openssl rand -base64 48 | tr -d '\n/+=' | cut -c1-48)
READ_PASS=$(openssl rand -base64 48 | tr -d '\n/+=' | cut -c1-48)
DATA_KEY=$(openssl rand -base64 48 | tr -d '\n/+=' | cut -c1-48)
# Shared with isec.net.cn (CAMERA_SECRET there) for automatic lineup provisioning.
ISEC_SECRET=$(openssl rand -base64 48 | tr -d '\n/+=' | cut -c1-48)
# TLS_FILE=tls.own.caddy   # use ./certs/fullchain.pem + privkey.pem instead of Let's Encrypt
ENV
echo "Wrote .env (mode 600). Copy ISEC_SECRET into the ISEC site's CAMERA_SECRET."
