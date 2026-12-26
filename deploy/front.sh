#!/bin/sh
# Starts the front (front.conf), and keeps pointing it at the website's certificate, which Caddy gets and renews.
# Without one, only the relay over TLS doesn't work. The website doesn't depend on it.
certificate() {
  if [ "$TLS_FILE" = tls.own.caddy ]; then crt=/certs/fullchain.pem key=/certs/privkey.pem
  else crt=$(ls -t /data/caddy/certificates/*/"$DOMAIN"/"$DOMAIN".crt 2>/dev/null | head -n 1); key=${crt%.crt}.key; fi
  mkdir -p /tmp/certificate
  if [ -s "$crt" ] && [ -s "$key" ]; then ln -sfn "$crt" /tmp/certificate/crt; ln -sfn "$key" /tmp/certificate/key; else return 1; fi
}
: > /tmp/ipv6.conf; : > /tmp/ipv6-web.conf
# The file can be there without any address, and nginx doesn't start on one that is missing.
if grep -q '^0*1 ' /proc/net/if_inet6 2>/dev/null; then echo 'listen [::]:443;' > /tmp/ipv6.conf; echo 'listen [::1]:8443 proxy_protocol;' > /tmp/ipv6-web.conf; fi
echo "map \$server_port \$domain { default '$DOMAIN'; }" > /tmp/domain.conf
# On a new server Caddy is still getting the first one.
while :; do certificate && sleep 60 || sleep 1; done &
exec nginx -g 'daemon off;'
