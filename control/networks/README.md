# Which addresses belong to VPNs

`networks.bin.gz` tells the server whether an address belongs to a VPN, a privacy relay, Tor or a server host, and which country any other address is in. The server reads it from disk, so no player's address is sent to a lookup service.

| Source | Used for | Licence |
|---|---|---|
| [asn-blocklist](https://www.npmjs.com/package/asn-blocklist) 1.20261220.0, from PeeringDB | Networks of server hosts | MIT |
| [datacenter-ip-ranges](https://www.npmjs.com/package/datacenter-ip-ranges) 1.4.3 | Cloud, Tor and iCloud Private Relay ranges | MIT |
| [@ip-location-db/iptoasn-asn](https://www.npmjs.com/package/@ip-location-db/iptoasn-asn), from iptoasn.com | Which network has an address | PDDL 1.0 |
| [@ip-location-db/geo-whois-asn-country](https://www.npmjs.com/package/@ip-location-db/geo-whois-asn-country), with data from the Number Resource Organization ([nro.net](https://www.nro.net)) | Countries | CC0, CC BY 4.0 |
| [@ip-location-db/iptoasn-country](https://www.npmjs.com/package/@ip-location-db/iptoasn-country), from iptoasn.com | Countries: only those that both sources agree on | PDDL 1.0 |
| [IANA time zone database](https://www.iana.org/time-zones) `zone.tab` | Time zones of a country | Public domain |

Made on 26 December 2026. VPNs move, so make it again every few months: unpack the five packages into folders named `asn-blocklist`, `datacenter-ip-ranges`, `iptoasn-asn`, `iptoasn-country` and `geo-whois-asn-country`, then run `node build.mjs <the folder around them>` and `npm test`. The lists `VPN` and `HOME` in `build.mjs` correct the sources by hand.
