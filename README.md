# ISEC Camera

Player cameras for ISEC broadcasts, in the browser. A player opens a personal link or scans a QR code, picks a camera and goes live. Nothing is installed.

The picture goes **straight from the player's browser to the PD's browser**, encrypted between the two. The server never receives video. It signs people in, hands out links and introduces the two browsers to each other.

```
player browser ═════════ video, DTLS-SRTP ═════════► PD browser or OBS
       │                                                 │
       └── HTTPS: "who wants to watch?" ──┐   ┌── HTTPS: "let me watch" + PD access token
                                          ▼   ▼
                              Caddy :443 ► control
                              STUN :3478/udp (tells each side its public address)

isec.net.cn ──signed lineup (HMAC)──► control: seats, players, links, QR codes
```

- **Quality.** 1080p at 30 fps and up to 6 Mbps by default. 720p uses about 2.5 Mbps, and 4K about 20 Mbps if the player picks it. When the connection is slow, the picture gets softer before it gets smaller.
- **Camera links.** Each player has their own link. Replace or remove it and the camera is gone within seconds.
- **PD access.** Each access covers one player, one station or everyone, can expire, and can be revoked.
- **ISEC.** isec.net.cn sends a match to a camera station, and the seats fill themselves. A seat's view link stays the same when the player changes. See [`integration/isec/`](integration/isec/README.md).

## What direct delivery means

Read this before relying on it for a show.

- **Some players may not connect.** The two networks have to accept a direct connection, and some don't: strict company or campus networks, some mobile carriers, and any network that blocks UDP. Such a player has no picture, and there is no backup path. Both sides are told. A phone hotspot or another network is the usual way out. [One large measurement](https://arxiv.org/abs/2604.12484) of a different peer-to-peer system saw direct connections succeed about 70% of the time between networks that both sit behind NAT. **Rehearse with every player on the network they will use.**
- **Each open view costs the player upload.** One view at 1080p uses up to 6 Mbps, two use 12. Every OBS source, grid and browser tab counts.
- **Limits.** A player can feed 4 views at once, or 2 from a phone. One PD access can open 3 of those per player, so it can take both places of a phone. If someone does that on purpose, revoke their access.
- **IP addresses are visible.** Anyone with PD access to a player can find that player's IP address, and the player's device sees the viewer's. Someone who knows a player's address could try to flood it, so give PD access only to crew you trust.
- **What the encryption covers.** Only the two browsers hold the keys, so nobody on the way can watch, including this server in normal running. The server does deliver the web pages and passes on the certificate fingerprints that the encryption relies on. Someone who took over the server could abuse that, so protect it.

This has been tested with Chromium on one machine, where the delay from camera to screen was about 0.04 s. Real networks add their own. It has not been tested with Safari, Firefox, OBS, vMix, phones, or across separate networks.

## Server

Without video, a small server is enough. These figures are estimates, not load tests.

| | Needed |
|---|---|
| CPU | 1 core or more. `CONTROL_CPUS` in `.env` (default 1) must not exceed the core count |
| RAM | 2 GB. Sign-in is the heaviest work, at 128 MB each and up to five at a time |
| Network | Any. Only pages and short messages pass through |
| Other | Public IPv4 address, Ubuntu 22.04 or 24.04, Docker CE 27 or newer |

## Deploy

1. **DNS.** Point `cam.isec.net.cn` at the server with an A record. Add an AAAA record only if you also turn on IPv6 with `echo 'COMPOSE_FILE=docker-compose.yml:docker-compose.ipv6.yml' >> .env`. Otherwise all IPv6 visitors share one rate limit. On Docker older than 27, also set `"ip6tables": true` in `/etc/docker/daemon.json`.
2. **Firewall.** Run `sudo deploy/ufw.sh`. It opens 22 (rate-limited), 80, 443 and UDP 3478. If the hosting provider has a firewall too, open the same ports there. **Without UDP 3478, players outside the PD's own network usually can't connect.**
3. **Settings.** Run `deploy/init.sh`. It asks for the domain and the Let's Encrypt email, then writes `.env` with random secrets.
4. **Certificate.** Let's Encrypt is automatic. To use your own, put `fullchain.pem` and `privkey.pem` in `./certs/` and set `TLS_FILE=tls.own.caddy` in `.env`.
5. **Start.** Run `docker compose up -d --build`.
6. **Admins.** For each person, run `docker compose exec control node dist/cli.js create-admin sean`. Type a password of at least 12 characters (it isn't shown), then add the printed secret to an authenticator app.
7. Open `https://cam.isec.net.cn` and sign in. Send a match from the ISEC admin, or add players by hand.

### Upgrade

Do this between matches, because the services restart.

```sh
git pull
sudo deploy/ufw.sh
docker compose up -d --build --remove-orphans
```

Then reload any player, admin or live view page that is open.

Coming from a version with HLS:

- `--remove-orphans` stops the old MediaMTX container.
- HLS links and playlists no longer work. Give the PD view links instead.
- Close port 8189 (TCP and UDP) in UFW and at the hosting provider. `deploy/ufw.sh` does not remove old rules, so run `sudo ufw delete allow 8189/tcp` and `sudo ufw delete allow 8189/udp`.
- `HOOK_SECRET`, `READ_PASS`, `PUBLIC_HOST` and `HLS_TMPFS` in `.env` are unused and can go. If `CONTROL_CPUS` is set, lower it to 1.
- Players, seats, links, admins and PD access are kept.

## Match day

**ISEC admin.** Open the match, choose **Cameras**, check a station and send the lineup. The [connection guide](integration/isec/README.md) covers setup and substitutions.

**Camera admin.** **Camera link** shows a player's link and QR code, and is where you replace the link or remove the player. **Needs attention** lists players who are offline, below 720p, below 20 fps, or live for 15 seconds without reporting a picture. **Views** is how many views the player is feeding.

**Player.** Open the link, check the preview and press **Go live**. Use 720p if the upload is slow. The page is in English and Simplified Chinese.

**PD.** On the board, open **PD access** and create one for a seat, a station or everyone. It lasts 12 hours unless you choose otherwise. Station and all-player access also cover players who join later. Then choose it under **View links for** and copy:

| Button | Gives |
|---|---|
| **Copy view link**, on a player's row | One camera, full frame, with no caption |
| **Copy view links**, with a count | A link for each player shown on the board, as names and links separated by tabs |
| **Copy grid link** | Every camera in that access on one page, following the lineup |

Anyone who has a view link can watch, so treat it like a password.

**OBS.** Add a **Browser Source** for each player, paste the view link, and set 1920 × 1080. Leave **Shutdown source when not visible** off so that scene switches are instant. With no picture the source is transparent and shows no text.

**vMix.** Add a **Web Browser** input with the view link at 1920 × 1080.

A grid of 36 players takes up to 216 Mbps on the PD's connection and one view from every player. Use station access for a smaller grid. There is no audio.

**If the server restarts** during a match, pictures that are already playing carry on for up to a minute without it. When it is back they blink once while the views are set up again. Nobody has to reload.

### Phones

- **iPhone and iPad:** iOS 16.4 or newer, in Safari. The camera pauses if Safari goes to the background or the screen locks. Low Power Mode can lower the frame rate. Switching cameras freezes the picture for about half a second.
- **Android:** Chrome.
- Turn the phone sideways, put it on a tripod and plug it in.

## Security

- Video is encrypted with DTLS-SRTP between the two browsers. Offers and answers that ask for anything but one encrypted video stream are refused.
- Only ports 80, 443 and UDP 3478 are published. Docker's published ports bypass UFW, so nothing else is.
- Camera links and PD tokens are 256-bit random values. The database holds a hash for checking them and a copy sealed with `DATA_KEY` so that an admin can copy them again.
- Tokens travel in the part of the link after `#`, which browsers don't send to servers, and then in a header or request body. The page removes them from the address bar.
- Revoking PD access tells the player's browser to stop sending to it. Replacing or removing a player's link also makes every PD's page hang up, even if that player has altered their own page. A PD's page that can't reach the server drops all pictures after a minute, because it can no longer check who is allowed.
- Admins sign in with a password (scrypt) and a 6-digit code. Sessions use `__Host-` cookies, CSRF tokens and an exact Origin check. A browser that has signed in before has its own attempt limit for 90 days, so strangers' failed attempts can't lock it out. A new browser shares the limit of its network: if it says there were too many attempts, wait a minute or use another network.
- Rate limits count IPv4 per address and IPv6 per /64. Valid camera links and PD tokens have their own limits, so strangers can't use up a player's share. Each PD access can start 20 views a minute per player.
- The ISEC API uses HMAC-SHA256 with a timestamp and single-use nonces. It is off unless `ISEC_SECRET` is set.
- Containers are read-only and drop all capabilities, except that Caddy may bind ports 80 and 443. Control and STUN run without root.
- STUN runs alone with no secrets. It answers a 20-byte request with 32 bytes (44 for IPv6), so it is of little use for amplifying an attack.
- To use other STUN servers, set `STUN_URLS` in `.env` (`stun:host:port`, separated by commas). Whoever runs them sees the addresses of players and viewers.
- There are no access logs.
- Back up the `control_data` volume and `.env`. Without them you have to send lineups and create access again.

## Development

```sh
(cd control && npm ci && npm run build && npm test)   # unit and integration tests
e2e/run.sh                                            # the whole stack on https://localhost, with a fake camera
```

Behind a proxy that intercepts TLS, run `EXTRA_CA=/path/ca.pem e2e/run.sh`. The CA is used only during the build.
