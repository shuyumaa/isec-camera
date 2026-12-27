#!/usr/bin/env bash
# Tests backup.sh with the real command line (control/dist, so build it first), real encryption, and a stand-in for Docker. No root needed.
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd); T=$(mktemp -d); trap 'rm -rf "$T"' EXIT; export T HERE HOME=$T
fails=0; ok() { if eval "$2"; then echo "ok   $1"; else echo "FAIL $1"; fails=$((fails + 1)); cat "$T/said"; fi; }
[[ -f $HERE/../control/dist/cli.js ]] || { echo "Build control first: (cd control && npm run build)"; exit 1; }
mkdir -p "$T/bin" "$T/server/deploy" "$T/volume"; export PATH="$T/bin:$PATH"
cat > "$T/bin/docker" <<'D'
#!/usr/bin/env bash
echo "$*" >> "$T/docker.log"; all=$*
case "$*" in
  *"node dist/cli.js"*) [[ -e $T/broken ]] && { echo half; exit 1; }
    DB_PATH=$T/volume/isec-camera.db DATA_KEY=$(sed -n 's/^DATA_KEY=//p' "$T/server/.env") exec node "$HERE/../control/dist/cli.js" ${all##*dist/cli.js} ;;
esac
D
chmod +x "$T/bin/docker"; cp "$HERE/backup.sh" "$T/server/deploy/" 2>/dev/null
KEY=k123456789012345678901234567890123456789; printf 'DOMAIN=cam.example.test\nDATA_KEY=%s\n' "$KEY" > "$T/server/.env"
db() { node --disable-warning=ExperimentalWarning -e 'const d=new(require("node:sqlite").DatabaseSync)(process.argv[1]);const r=/^select/i.test(process.argv[2])?d.prepare(process.argv[2]).all():d.exec(process.argv[2]);if(r)console.log(r.map(x=>Object.values(x).join()).join("\n"))' "$T/volume/isec-camera.db" "$1"; }
run() { bash "$T/server/deploy/backup.sh" "$@" > "$T/said" 2>&1; }; files() { ls "$T/server/backups" 2>/dev/null | grep "$1"; }
printf 'a password of mine\n' | DB_PATH=$T/volume/isec-camera.db DATA_KEY=$KEY node "$HERE/../control/dist/cli.js" create-admin sean > "$T/said" 2>/dev/null
secret=$(sed -n 's/^ *secret: //p' "$T/said")
ok "a new admin's authenticator secret is sealed" '[[ -n $secret && $(db "select totp_secret from admins") == sealed:* ]]'
ok "no admin without DATA_KEY" '! printf "a password of mine\n" | DB_PATH=$T/volume/isec-camera.db DATA_KEY= node "$HERE/../control/dist/cli.js" create-admin eve > "$T/said" 2>&1 && [[ $(db "select count(*) from admins") == 1 ]]'

printf 'a password of mine\n' | DB_PATH=$T/volume/isec-camera.db DATA_KEY=$KEY node "$HERE/../control/dist/cli.js" reset-admin sean > "$T/said" 2>/dev/null
ok "a lost authenticator is replaced from the command line" '[[ -n $secret && -n $(sed -n "s/^ *secret: //p" "$T/said") && $(sed -n "s/^ *secret: //p" "$T/said") != "$secret" && $(db "select count(*) from admins") == 1 && $(db "select totp_secret from admins") == sealed:* ]]'
ok "and only of an admin there is" '! printf "a password of mine\n" | DB_PATH=$T/volume/isec-camera.db DATA_KEY=$KEY node "$HERE/../control/dist/cli.js" reset-admin eve > "$T/said" 2>&1 && [[ $(db "select count(*) from admins") == 1 ]]'

run daily; first=$(files daily)
ok "makes one encrypted file and a key, both for root only" '[[ $first == daily-*.tar.gpg && $(stat -c %a "$T/server/.backup-key" "$T/server/backups" "$T/server/backups/$first" | tr "\n" " ") == "600 700 600 " ]]'
ok "shows nothing of what is inside" '! grep -aqE "SQLite format|$KEY|sean" "$T/server/backups/$first"'
ok "never says the key" '! grep -q "$(cat "$T/server/.backup-key")" "$T/said" "$T/docker.log"'
: > "$T/broken"; ! run daily; ok "a failed backup says so and leaves no file" '[[ $(files .) == "$first" ]] && grep -qi "failed" "$T/said"'; rm "$T/broken"

for i in 1 2 3 4 5 6 7; do touch -d "$i hours ago" "$T/server/backups/update-2026-01-0$i.tar.gpg"; done; touch -d "20 days ago" "$T/server/backups/daily-old.tar.gpg"; touch "$T/server/backups/mine.txt"
run update; ok "keeps the last five from before updates and two weeks of daily ones, and nobody else's files" '[[ $(files update | wc -l) == 5 && -z $(files daily-old) && -n $(files "$first") && -n $(files mine.txt) ]]'

db "delete from admins; insert into settings values ('later','1')" >/dev/null; : > "$T/docker.log"
run restore "$T/server/backups/$first"; ok "won't restore without being told it's sure" '[[ -z $(db "select username from admins") ]] && grep -q -- --yes "$T/said"'
run restore "$T/server/backups/$first" --yes
ok "restores the database" '[[ $(db "select username from admins") == sean && -z $(db "select * from settings where name='"'later'"'") ]]'
ok "with the server stopped meanwhile, and started again" '[[ $(grep -nE "stop control" "$T/docker.log" | head -1 | cut -d: -f1) -lt $(grep -n "cli.js restore" "$T/docker.log" | head -1 | cut -d: -f1) ]] && tail -1 "$T/docker.log" | grep -q " up -d"'
ok "keeps what was there before" 'ls "$T/volume" | grep -q before-restore'

echo garbage > "$T/bad.tar.gpg"; : > "$T/docker.log"; ! run restore "$T/bad.tar.gpg" --yes
ok "a damaged file changes nothing, and doesn't stop the server" '[[ $(db "select username from admins") == sean ]] && ! grep -q stop "$T/docker.log"'
sed -i 's/^DATA_KEY=k/DATA_KEY=x/' "$T/server/.env"; ! run restore "$T/server/backups/$first" --yes
ok "refuses when the DATA_KEY here is another one, which couldn't open it" 'grep -q DATA_KEY "$T/said" && ! grep -q stop "$T/docker.log"'

# A new server: nothing but the code, the file and the key from the password manager.
key=$(cat "$T/server/.backup-key"); cp "$T/server/backups/$first" "$T/away.tar.gpg"; rm -rf "$T/server/.env" "$T/server/.backup-key" "$T/server/backups" "$T/volume"/*
! run restore "$T/away.tar.gpg" --yes < /dev/null; ok "needs the key" '[[ ! -e $T/server/.env ]]'
run restore "$T/away.tar.gpg" --yes <<< "$key"
ok "brings back a lost server with .env" 'grep -qx "DATA_KEY=$KEY" "$T/server/.env" && [[ $(stat -c %a "$T/server/.env") == 600 && $(db "select username from admins") == sean && $(cat "$T/server/.backup-key") == "$key" ]]'
db "insert into consents values ('p','d','m1','parent','face','1','=Aust\"1N, x','a1',1766700000000)" >/dev/null
ok "lists consents for a spreadsheet, and no formula runs in it" 'docker compose exec -T control node dist/cli.js consents > "$T/said" && [[ $(sed -n 2p "$T/said") == "\"2025-12-25T22:00:00.000Z\",\"'"'"'=Aust\"\"1N, x\",\"a1\",\"m1\",\"parent\",\"face\",\"1\"" ]]'
exit $fails
