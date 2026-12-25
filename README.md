# ISEC Camera

Browser-only player cameras for ISEC broadcasts. A player opens their personal link or scans a QR code,
picks the front or back camera, and goes live. By default that is 1080p30 at about 6 Mbps, with 4K available
if the player chooses it. Nothing is installed: a phone uses Safari or Chrome, a PC uses Chrome, Edge or
Safari. The PD pulls each player into the broadcast as a **live view** with low delay, or as an
**AES-128-encrypted HLS** stream. The live view can go straight from the player's browser to the PD's (see
[Delivery](#delivery)). Everything runs on one Ubuntu server with Docker.

```
Upload (not used in Direct only)
player browser ──WHIP/HTTPS──► Caddy :443 ──► MediaMTX (WebRTC, auth via control)
      └────── media: DTLS-SRTP, UDP/TCP :8189 ──┘          │ RTSP (internal only)
                                                           ▼
                                  tmpfs HLS ◄── ffmpeg -c copy + AES-128 (control)
PD (OBS/vMix), best path first
  Direct  player browser ═══ DTLS-SRTP ═══► PD browser   (control only introduces the two)
  Relay   MediaMTX ──WHEP──► PD browser
  HLS     Caddy ◄── tmpfs ──► PD browser or media player (every request authorised by control)

STUN :3478/udp   tells each side of a WebRTC view its public address
isec.net.cn ──signed lineup (HMAC)──► control: seats, players, links, QR codes
```

- **Quality.** The default is 1080p30 at about 6 Mbps. 720p (about 2.5 Mbps) is available directly and as a fallback when the camera can't do 1080p. 4K30 (about 20 Mbps) happens only when the player picks it. The encoder keeps resolution and drops quality first (`degradationPreference: maintain-resolution`, `maxBitrate` set).
- **No video conversion.** The server never decodes video. Browsers send H.264 and ffmpeg only repackages it. A camera that sends VP8/VP9 gets no HLS. It still shows in the live view, and the board marks it "No HLS (VP8)".
- **Per-player ingest tokens.** These are 256-bit, stored hashed (plus sealed with `DATA_KEY` so the admin can show the QR again), and can be rotated or revoked instantly. The live session is kicked, and the server keeps retrying the kick every second until it succeeds.
- **Per-viewer PD tokens.** Each token covers one feed, one station or all feeds, can expire, and is revocable. The token sits in the URL *path* on every playlist, key and segment request. Relative URIs inherit it, so the ffmpeg query-string issue (trac #9552) doesn't arise. Keys rotate every 10 minutes and are served only to valid viewer tokens.
- **ISEC integration.** isec.net.cn sends a match to a camera station. Players are assigned to seats (`M1-A1…A6`, `M1-B1…B6`) with no manual entry. Each seat's HLS URL is stable, so PD inputs stay the same when players change. See [`integration/isec/`](integration/isec/README.md).
- **Admin.** Password (scrypt) plus TOTP, `__Host-` session cookies, CSRF tokens and an exact-Origin check.

## Server to rent

Sized for 3 concurrent matches: 30 players, 36 with subs.

| | Recommended | Why |
|---|---|---|
| CPU | 2 vCPU minimum, 4 comfortable (x86-64, AES-NI) | CPU goes to TLS, WebRTC forwarding and repackaging H.264. Set `CONTROL_CPUS` in `.env` (default 1.5) to at most the core count |
| RAM | 4 GB minimum, 8 comfortable | HLS tmpfs (`HLS_TMPFS`, default 1g; ~350 MB used at 30 feeds), MediaMTX buffers, login hashing (128 MB each) |
| Network | 500 Mbps–1 Gbps **symmetric**, unmetered or ≥ 10 TB/month | 36 × 6 Mbps ≈ 220 Mbps in, plus PD pulls out (each feed ≈ 6 Mbps per viewer) |
| Disk | 40 GB SSD | Nothing is recorded |
| Other | Public IPv4, UDP allowed inbound (8189 and 3478), Ubuntu 22.04/24.04 | 8189 carries WebRTC media, with TCP 8189 as the fallback. 3478 is STUN, needed for direct delivery |

Pick a region near the venue (for mainland China, a CN region with ICP filing for `isec.net.cn`). 4K for everyone needs about 20 Mbps × players, so keep it for a few hero cams.

## Deploy (Ubuntu 22.04/24.04, Docker CE ≥ 27)

1. DNS: point `cam.isec.net.cn` at the server with an A record. Add an AAAA record **only** if you also enable IPv6 in compose: `echo 'COMPOSE_FILE=docker-compose.yml:docker-compose.ipv6.yml' >> .env`. Without that, every IPv6 visitor would share one rate-limit bucket. On Docker older than 27, also set `"ip6tables": true` in `/etc/docker/daemon.json`.
2. Firewall: `sudo deploy/ufw.sh`. This opens 22 (rate-limited), 80, 443/tcp+udp, 3478/udp and 8189/tcp+udp. If the cloud provider has its own firewall (security group), open the same ports there, including **UDP 3478**.
3. Run `deploy/init.sh`. It asks for the domain, the Let's Encrypt email and the server's public IP, then writes `.env` with random secrets (mode 600), including `ISEC_SECRET` for the ISEC site.
4. TLS: Let's Encrypt is automatic. To use your own certificate instead, put `fullchain.pem` and `privkey.pem` in `./certs/` and set `TLS_FILE=tls.own.caddy` in `.env`.
5. `docker compose up -d --build`.
6. Create each admin (Sean, the PD, staff):
   ```sh
   docker compose exec control node dist/cli.js create-admin sean
   ```
   Type the password (12+ characters; it is not echoed). Add the printed secret to an authenticator app.
7. Open `https://cam.isec.net.cn` and sign in. Then send a match from the ISEC admin, or add players by hand.

### Upgrade

Do this between matches, because the services restart.

```sh
git pull
sudo deploy/ufw.sh
docker compose up -d --build
```

Then reload any player, admin and live view page that was already open. When upgrading to the first version with direct delivery, also open UDP 3478 in the cloud provider's firewall. The delivery setting starts as **Through the server**.

### Match day

**ISEC admin** — Open the match, choose **Cameras**, check a station and send the lineup. The [connection guide](integration/isec/README.md) covers setup, seat assignments and substitutions. Manual players can also use **Add player** on the camera board.

**Camera admin** — Use **Needs attention** to isolate offline players, stalled HLS, low resolution, frame rates below 20 fps, cameras that can't be sent as HLS and missing reports. Search by name, team or seat. **Live** counts fresh playlists (in Direct only, connected player pages), including feeds with quality warnings, so the counts overlap. A new feed gets 15 seconds to prepare HLS. A playlist without an update for 15 seconds is stale. If polling stops, the board warns that it is showing previous values. Use **Link & QR** to share, replace or remove a player's camera link.

**Player** — Scan the QR code or open the personal link. Pick a camera and check the actual preview size. Keep 1080p for normal use, try 720p on a limited upload, or choose 4K if the camera and connection can handle it. Press **Go live**. The page supports English and Simplified Chinese.

### Delivery

One setting for the whole site, changed with the **Delivery** button on the camera board.

| Delivery | Delay in the live view | What a player uploads | What works |
|---|---|---|---|
| **Through the server** (default) | Well under a second by relay, several seconds by HLS | One copy, to the server | Live view (relay, then HLS), HLS links, playlist. Works on the most networks |
| **Direct, with server backup** | Well under a second | One copy to the server, plus one for each direct view that is open | Live view (direct, then relay, then HLS), HLS links, playlist |
| **Direct only** | Well under a second | One copy for each direct view that is open, none to the server | Live view (direct only). HLS links and playlists stop working. No picture if the two networks can't connect directly |

The live view starts through the server even in the default setting, and is already much faster than HLS.
Measured from camera to screen with everything on one machine: about 0.04 s by Direct or Relay, 6.6 s by HLS.
Real networks add their own latency, twice for Relay because the video goes by way of the server.

**Server load:** Direct only carries no video through the server. Direct, with server backup still receives one upload per player, so that HLS and the backup are ready.

Which to choose:

- **Through the server** if players have limited upload, you don't want IP addresses exposed, or you haven't rehearsed direct delivery on the real networks.
- **Direct, with server backup** if you want video to go straight to the PD, players have upload to spare and showing IP addresses to the PD is acceptable.
- **Direct only** if the server must carry no video, the crew needs no HLS, and a rehearsal showed that every player connects directly. A player who can't has no picture at all.

The live view moves to the next path by itself when one fails, and keeps trying the better ones in the background. The grid names the path under each camera: **Direct**, **Relay** or **HLS**. The single-camera view shows no name. Changing delivery switches live cameras without reloading the player page, but the picture can break for a few seconds, so don't change it on air.

Direct delivery has been tested only in Chromium on one machine. Before a broadcast, rehearse on the real networks, phones and OBS. Safari, Firefox and vMix have not been tested with it.

**Upload cost.** At 1080p each copy is about 6 Mbps (720p about 2.5, 4K about 20). In Direct, with server backup, one open direct view means about 12 Mbps from that player, and two mean about 18 Mbps. Every open view counts, including each camera in a live grid, a second OBS source and a crew member's browser tab.

**Limits.** At most 4 direct views per player (2 if the player is on a phone), and 3 per PD access for each player. A view over the limit uses the relay. In Direct only it has no picture.

**IP addresses.** A direct connection shows the player's IP address to anyone with PD access to that player, and shows the viewer's address to the player's device. For players this is a denial-of-service risk. Through the server does not do this.

**Trust.** Direct video is encrypted (DTLS-SRTP) between the two browsers, so the server never holds the keys. The server does pass along the certificate fingerprints that the encryption relies on, so it is trusted not to tamper with that exchange. This is no protection against a compromised server. Relay and HLS video pass through the server.

**STUN.** The server runs its own STUN service on UDP 3478, which tells each browser its public address. To use other servers, set `STUN_URLS` in `.env` (comma-separated `stun:host:port`) and run `docker compose up -d`. Whoever runs those servers sees the addresses of players and viewers.

**If the server restarts** during a match, direct pictures that are already playing stay up for up to about a minute without it. When it is back, they break briefly while the views are set up again. Relay and HLS pictures stop, and can take around 20 seconds to return after it is back. Cameras and live views reconnect without anyone reloading, and the delivery setting and PD access are kept.

### PD outputs

Create **PD access** for one seat, a station or all players. The form defaults to 12 hours. A station or full-lineup credential also covers future occupants. Revoke it when the crew finishes. Treat every copied URL or playlist as a credential.

On the board, choose the PD access, then the link type: **Live view** or **HLS**.

| Control | Use |
|---|---|
| **Copy live** (on a player's row, link type Live view) | One camera, full frame with no caption. For an OBS Browser Source or a vMix Web Browser input. |
| **Copy HLS** (on a player's row, link type HLS) | The individual encrypted stream, for an OBS Media Source or a vMix stream input. |
| **Copy live URLs** or **Copy HLS URLs**, with a count | The visible, permitted players as tab-separated names and URLs. Search, station and status filters apply. |
| **Copy live grid** | All cameras in the access scope on one page, for a browser or an OBS Browser Source. It labels offline seats and updates as players change. Hidden browser tabs release their streams. |
| **Copy playlist** | The extended M3U channel list of HLS streams, for a compatible player such as VLC. Reopen it for roster changes. It includes offline seats in lineup order. |

In Direct only, the HLS link type, **Copy playlist** and **Copy base URL** are disabled.

**OBS, one source per player**

1. On the board, choose the PD access and set the link type to **Live view**. Press **Copy live** on the player's row.
2. In OBS, add a **Browser Source** and paste the URL.
3. Set width 1920 and height 1080.
4. Leave **Shutdown source when not visible** off, so that scene switches are instant. The camera keeps playing while hidden.

With no picture the source is transparent, and in OBS it shows no status text.

**vMix.** Add a **Web Browser** input with the live URL, at 1920×1080. If it shows no picture, or if you prefer HLS, copy the HLS URL and add it as a stream input. HLS is not available in Direct only.

The grid and playlist always follow the selected PD access, regardless of board filters. Create station access to share only that station. A scoped credential restricts the live view, playlist, HLS segments and keys on the server.

The viewer downloads and decodes every playing feed, with no mosaic encoder on the server. At 6 Mbps per camera a 36-player grid can use roughly 216 Mbps per viewer before overhead. In the direct settings, that grid also makes each live player upload one more copy. Use a smaller scope or 720p if the viewing machine or network struggles. Video has no audio.

### Phones (no app)

- **iPhone/iPad: Safari, iOS 16.4+.** The page uses `getUserMedia` (front/back via `facingMode`, extra lenses in the camera list), WebRTC with H.264, `RTCRtpSender.replaceTrack` to switch cameras without dropping the feed, and the Screen Wake Lock API.
  - iOS runs only one camera at a time, so a switch freezes the picture for about half a second.
  - iOS Safari pauses the camera when the page goes to the background or the screen locks. Keep Safari in front and plug the phone in.
  - Low Power Mode can cap the frame rate.
  - Portrait sends a portrait picture, so the page asks players to turn the phone sideways.
  - Other iOS browsers use the same WebKit engine and behave the same.
- **Android: Chrome.** It behaves the same as iOS, and the camera may keep running in the background.
- A phone tripod and a charger are the most important accessories.

## Security notes

- Published ports are only **80, 443, 3478 (UDP) and 8189**. Docker-published ports bypass UFW, which is why nothing else is published. The MediaMTX API and RTSP are internal only, and both require control's credentials.
- The STUN service on 3478 runs in its own read-only, non-root container with no secrets. It answers only Binding requests, with only the sender's address, so it cannot be used to amplify traffic.
- Internal endpoints (the MediaMTX auth hook, HLS `forward_auth` and the key server) listen on a separate port (3001) that Caddy never routes. `/internal/*` returns 404 publicly.
- All containers run read-only with `cap_drop: ALL` and `no-new-privileges`. Control and MediaMTX run as non-root. Memory, CPU and pid limits are set.
- HLS keys live on a **tmpfs** and segments on another tmpfs, so neither is ever written to disk or included in backups.
- Rate limits:
  - IPv4 is limited per address and IPv6 per /64.
  - Valid player sessions and stats are limited per player. Unknown links share an IP limit.
  - A valid publish token is never blocked by IP.
  - Each PD access can start 20 direct views a minute per player.
  - The account lock counts failed logins only, and the right password plus code always gets in.
  - Password hashing is capped at 4 concurrent, with a 16-deep queue.
- The poller kicks:
  - revoked players;
  - sessions that began before their token was rotated;
  - streams over 40 Mbps;
  - streams whose HLS output passes 256 MB (no keyframes);
  - any upload while delivery is Direct only.
- Direct and relay views end within seconds when their PD access is revoked or expires, or the delivery setting no longer allows them.
- ISEC API: HMAC-SHA256 over the method, path, timestamp, nonce and body hash. The timestamp must be within ±5 min, and each nonce is accepted once (stored in SQLite, so it survives restarts). The API is off unless `ISEC_SECRET` is set.
- Player tokens travel in the URL **fragment**, which is never sent to the server, and are then sent as a WHIP `Bearer` header. The page removes the token from the address bar.
- HTTP compression of HTML is off (BREACH). There are no access logs, and Caddy handler-error logs are off, because PD URLs contain viewer tokens.
- Back up the `control_data` volume (the SQLite database). Losing it means re-sending lineups and re-issuing PD access.
- Known limit: the packager's RTSP password appears in the ffmpeg command line inside the control container. Only the container's own user can see it there, and the stream it opens is internal only.

## Development

```sh
(cd control && npm ci && npm run build && npm test)        # unit + integration (set MEDIAMTX_BIN to a mediamtx binary for the packager test)
e2e/run.sh                              # full stack on https://localhost + Chromium fake camera
```
Behind a TLS-intercepting proxy, build with `EXTRA_CA=/path/ca.pem e2e/run.sh`. The CA is used only during the build.
