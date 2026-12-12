# ISEC Camera

Browser-only player cameras for ISEC broadcasts. A player opens their personal link or scans a QR code,
picks the front or back camera, and goes live. By default that is 1080p30 at about 6 Mbps, with 4K available
if the player chooses it. Nothing is installed: a phone uses Safari or Chrome, a PC uses Chrome, Edge or
Safari. The server turns each player into an **AES-128-encrypted HLS** stream that the PD pulls into the
broadcast. Everything runs on one Ubuntu server with Docker.

```
player browser ──WHIP/HTTPS──► Caddy :443 ──► MediaMTX (WebRTC ingest, auth via control)
      └────── media: DTLS-SRTP, UDP/TCP :8189 ──┘          │ RTSP (internal only)
                                                           ▼
PD (OBS/vMix) ◄──HTTPS── Caddy ◄── tmpfs HLS ◄── ffmpeg -c copy + AES-128 (control)
                         └─ every playlist/segment/key request authorised by control
isec.net.cn ──signed lineup (HMAC)──► control: seats, players, links, QR codes
```

- **Quality.** The default is 1080p30 at about 6 Mbps. 720p (about 2.5 Mbps) is the fallback when the camera can't do 1080p. 4K30 (about 20 Mbps) happens only when the player picks it. The encoder keeps resolution and drops quality first (`degradationPreference: maintain-resolution`, `maxBitrate` set).
- **No transcoding.** Browsers send H.264 and ffmpeg only repackages it. If a browser sends VP8/VP9 instead, it is converted, but capped at 1080p30 with the CPU limited.
- **Per-player ingest tokens.** These are 256-bit, stored hashed (plus sealed with `DATA_KEY` so the admin can show the QR again), and can be rotated or revoked instantly. The live session is kicked, and the server keeps retrying the kick every second until it succeeds.
- **Per-viewer PD tokens.** Each token covers one feed or all feeds, can expire, and is revocable. The token sits in the URL *path* on every playlist, key and segment request. Relative URIs inherit it, so the ffmpeg query-string issue (trac #9552) doesn't arise. Keys rotate every 10 minutes and are served only to valid viewer tokens.
- **ISEC integration.** isec.net.cn sends a match to a camera station. Players are assigned to seats (`M1-A1…A6`, `M1-B1…B6`) with no manual entry. Each seat's HLS URL is stable, so PD inputs stay the same when players change. See [`integration/isec/`](integration/isec/README.md).
- **Admin.** Password (scrypt) plus TOTP, `__Host-` session cookies, CSRF tokens and an exact-Origin check.

## Server to rent

Sized for 3 concurrent matches: 30 players, 36 with subs.

| | Recommended | Why |
|---|---|---|
| CPU | 2 vCPU minimum, 4 comfortable (x86-64, AES-NI) | H.264 is only repackaged. CPU matters for TLS, WebRTC and the rare VP8/VP9 conversion. Set `CONTROL_CPUS` in `.env` (default 1.5) to at most the core count |
| RAM | 4 GB minimum, 8 comfortable | HLS tmpfs (`HLS_TMPFS`, default 1g; ~350 MB used at 30 feeds), MediaMTX buffers, login hashing (128 MB each) |
| Network | 500 Mbps–1 Gbps **symmetric**, unmetered or ≥ 10 TB/month | 36 × 6 Mbps ≈ 220 Mbps in, plus PD pulls out (each feed ≈ 6 Mbps per viewer) |
| Disk | 40 GB SSD | Nothing is recorded |
| Other | Public IPv4, UDP allowed inbound (8189), Ubuntu 22.04/24.04 | WebRTC media. TCP 8189 is the fallback |

Pick a region near the venue (for mainland China, a CN region with ICP filing for `isec.net.cn`). 4K for everyone needs about 20 Mbps × players, so keep it for a few hero cams.

## Deploy (Ubuntu 22.04/24.04, Docker CE ≥ 27)

1. DNS: point `cam.isec.net.cn` at the server with an A record. Add an AAAA record **only** if you also enable IPv6 in compose: `echo 'COMPOSE_FILE=docker-compose.yml:docker-compose.ipv6.yml' >> .env`. Without that, every IPv6 visitor would share one rate-limit bucket. On Docker older than 27, also set `"ip6tables": true` in `/etc/docker/daemon.json`.
2. Firewall: `sudo deploy/ufw.sh`. This opens 22 (rate-limited), 80, 443/tcp+udp and 8189/tcp+udp.
3. Run `deploy/init.sh`. It asks for the domain, the Let's Encrypt email and the server's public IP, then writes `.env` with random secrets (mode 600), including `ISEC_SECRET` for the ISEC site.
4. TLS: Let's Encrypt is automatic. To use your own certificate instead, put `fullchain.pem` and `privkey.pem` in `./certs/` and set `TLS_FILE=tls.own.caddy` in `.env`.
5. `docker compose up -d --build`.
6. Create each admin (Sean, the PD, staff):
   ```sh
   docker compose exec control node dist/cli.js create-admin sean
   ```
   Type the password (12+ characters; it is not echoed). Add the printed secret to an authenticator app.
7. Open `https://cam.isec.net.cn` and sign in. Then send a match from the ISEC admin, or add players by hand.

### Match day

| Who | What |
|---|---|
| ISEC admin | On the match page, pick a camera station (1–3) and **Send to cameras**. Each player gets a link and a QR code. A sub swap or the next match on the same station re-uses the seats, and the old links stop working. |
| Camera admin | The live board shows every seat: resolution, fps, bitrate and how long it has been live. **Link & QR** shows a player's QR to scan from the screen. **New link** rotates; **Remove** revokes. Manual players work too. |
| Player | Scan the QR code or open the link. Choose **Front/Back** (phones) or a camera (PCs), keep **1080p**, and press **Go live**. Before going live, the page shows what it will send (resolution, 30 fps, Mbps) and warns if the connection looks too slow. The page is in English and 简体中文. |
| PD | **New access** gives `https://cam.isec.net.cn/hls/<viewer-token>/`. Each seat's feed is `<base><stream>/index.m3u8`. **Copy HLS URL** on a card gives the full URL. Use it as an OBS *Media Source* or a vMix *Stream* input. Seat URLs never change, so set the inputs up once. |

Latency is about 4–8 s (2 s segments, 6 in the playlist). Video only: player cams carry no audio. If a
player's network blips, the feed resumes with the same URL. HLS numbering continues across restarts, so OBS
and vMix don't stall.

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

- Published ports are only **80, 443 and 8189**. Docker-published ports bypass UFW, which is why nothing else is published. The MediaMTX API and RTSP are internal only, and both require control's credentials.
- Internal endpoints (the MediaMTX auth hook, HLS `forward_auth` and the key server) listen on a separate port (3001) that Caddy never routes. `/internal/*` returns 404 publicly.
- All containers run read-only with `cap_drop: ALL` and `no-new-privileges`. Control and MediaMTX run as non-root. Memory, CPU and pid limits are set.
- HLS keys live on a **tmpfs** and segments on another tmpfs, so neither is ever written to disk or included in backups.
- Rate limits:
  - IPv4 is limited per address and IPv6 per /64.
  - Player stats are limited per token, so a venue NAT can't lock players out.
  - A valid publish token is never blocked by IP.
  - The account lock counts failed logins only, and the right password plus code always gets in.
  - Password hashing is capped at 4 concurrent, with a 16-deep queue.
- The poller kicks:
  - revoked players;
  - sessions that began before their token was rotated;
  - streams over 40 Mbps;
  - streams whose HLS output passes 256 MB (no keyframes).
- ISEC API: HMAC-SHA256 over the method, path, timestamp, nonce and body hash. The timestamp must be within ±5 min, and each nonce is accepted once (stored in SQLite, so it survives restarts). The API is off unless `ISEC_SECRET` is set.
- Player tokens travel in the URL **fragment**, which is never sent to the server, and are then sent as a WHIP `Bearer` header. The page removes the token from the address bar.
- HTTP compression of HTML is off (BREACH). There are no access logs, and Caddy handler-error logs are off, because PD URLs contain viewer tokens.
- Back up the `control_data` volume (the SQLite database). Losing it means re-sending lineups and re-issuing PD access.
- Known limit: the packager's RTSP password appears in the ffmpeg command line inside the control container. Only the container's own user can see it there, and the stream it opens is internal only.

## Development

```sh
cd control && npm ci && npm test        # unit + integration (set MEDIAMTX_BIN to a mediamtx binary for the packager test)
e2e/run.sh                              # full stack on https://localhost + Chromium fake camera
```
Behind a TLS-intercepting proxy, build with `EXTRA_CA=/path/ca.pem e2e/run.sh`. The CA is used only during the build.
