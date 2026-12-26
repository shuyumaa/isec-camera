#!/usr/bin/env bash
# Backs up the database and .env into one encrypted file in backups/, and restores from one. Run as root.
#   deploy/backup.sh                         now (deploy/updater.sh does this once a day, and before each update)
#   deploy/backup.sh restore <file> --yes    replaces the database with the one in the file
# The key is in .backup-key. Keep a copy of it and of the newest file somewhere else: this disk may be what is lost.
set -uo pipefail
umask 077
cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/.." || exit 1
fail() { echo "$1" >&2; exit 1; }
command -v gpg >/dev/null || fail "The backup failed: gpg isn't installed. Run: apt install gpg"
mkdir -p backups && chmod 700 backups && W=$(mktemp -d "$PWD/backups/.work.XXXXXX") || fail "The backup failed: can't write to backups/."
export GNUPGHOME=$W/gpg; mkdir "$GNUPGHOME"
trap 'gpgconf --kill all 2>/dev/null; rm -rf "$W"' EXIT
crypt() { gpg --batch --yes --quiet --no-tty --pinentry-mode loopback --passphrase-file "$W/key" "$@" 2>/dev/null; }

backup() {
  local out="backups/$1-$(date +%Y-%m-%d-%H%M%S).tar.gpg"
  [[ -s .backup-key ]] || openssl rand -hex 24 > .backup-key || fail "The backup failed: can't make a key."
  cp .backup-key "$W/key"; cp .env "$W/.env" || fail "The backup failed: no .env here."
  timeout 300 docker compose exec -T control node dist/cli.js backup < /dev/null > "$W/isec-camera.db" 2> "$W/why" || fail "The backup failed: $(tail -n 1 "$W/why" | cut -c1-200)"
  tar -C "$W" -cf "$W/tar" .env isec-camera.db && crypt --symmetric --cipher-algo AES256 -o "$W/out" "$W/tar" || fail "The backup failed: couldn't encrypt it."
  crypt --decrypt "$W/out" | cmp -s - "$W/tar" || fail "The backup failed: it can't be read back."
  mv "$W/out" "$out" || fail "The backup failed: can't write to backups/."
  # Old ones go only now that there is a new one.
  find backups -maxdepth 1 -type f \( -name 'daily-*.tar.gpg' -o -name 'update-*.tar.gpg' \) -mtime +13 -delete
  ls -t backups/update-*.tar.gpg 2>/dev/null | tail -n +6 | xargs -r rm -f --
  echo "Saved $out"
}

restore() {
  local file=$1 ok=0
  [[ -f $file ]] || fail "There is no file $file."
  [[ ${2:-} == --yes ]] || fail "This replaces everything on this server with what was there then: links and PD access revoked since work again. To go ahead, add --yes."
  if [[ -s .backup-key ]]; then cp .backup-key "$W/key"
  else read -rsp "Backup key: " key; echo; [[ -n $key ]] || fail "It needs the key from .backup-key on the old server."; echo "$key" > "$W/key"; fi
  crypt --decrypt -o "$W/tar" "$file" && tar -C "$W" -xf "$W/tar" .env isec-camera.db || fail "Couldn't open this file. It's damaged, or made with another key. Nothing was changed."
  if [[ -e .env ]]; then
    [[ $(grep '^DATA_KEY=' .env) == "$(grep '^DATA_KEY=' "$W/.env")" ]] || fail "The DATA_KEY in .env here isn't the one this backup was made with. Move .env away to use the one in the backup. Nothing was changed."
  else cp "$W/.env" .env; fi
  [[ -s .backup-key ]] || cp "$W/key" .backup-key
  docker compose stop control || fail "Couldn't stop the server. Nothing was changed."
  docker compose run --rm -T --no-deps control node dist/cli.js restore < "$W/isec-camera.db" && ok=1
  docker compose up -d --build || fail "The server didn't start. Look at the logs."
  [[ $ok == 1 ]] || fail "The restore failed. The database is as it was."
  echo "Restored. The database from before is kept as isec-camera.db.before-restore in the control_data volume."
}

case "${1:-daily}" in
  daily|update) backup "${1:-daily}" ;;
  restore) restore "${2:-}" "${3:-}" ;;
  *) fail "Usage: backup.sh [restore <file> --yes]" ;;
esac
