#!/bin/sh
# Makes networks.bin.gz again from the newest lists. .github/workflows/networks.yml runs this once a month.
# The packages are only read: npm checks what it downloads, and nothing in them is run.
set -eu
cd "$(dirname "$0")"
FROM=$(mktemp -d); trap 'rm -rf "$FROM"' EXIT
for P in asn-blocklist datacenter-ip-ranges @ip-location-db/iptoasn-asn @ip-location-db/geo-whois-asn-country @ip-location-db/iptoasn-country; do
  NAME=${P#@ip-location-db/}
  mkdir "$FROM/$NAME"
  FILE=$(npm pack --silent --pack-destination "$FROM" "$P")
  tar -xzf "$FROM/$FILE" -C "$FROM/$NAME" --strip-components=1
  VERSION=$(node -p 'require(process.argv[1]).version' "$FROM/$NAME/package.json")
  echo "$P $VERSION"
  sed -i "s#^| \[$P\](\([^)]*\))\( [0-9.]*\)\?#| [$P](\1) $VERSION#" README.md
done
node build.mjs "$FROM" "$@"
sed -i "s/^Made on [^.]*\./Made on $(LC_ALL=C date -u '+%-d %B %Y')./" README.md
