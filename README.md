# ISEC Camera

Browser-only player cameras for ISEC broadcasts. A player opens their personal link and sends their
camera at up to 4K. The server turns each player into an **AES-128-encrypted HLS** stream that the PD
pulls into the broadcast. Everything runs on one Ubuntu server with Docker.

```
player browser ──WHIP/HTTPS──► Caddy :443 ──► MediaMTX (WebRTC ingest, auth via control)
      └────── media: DTLS-SRTP, UDP/TCP :8189 ──┘          │ RTSP (internal only)
                                                           ▼
PD (OBS/vMix) ◄──HTTPS── Caddy ◄── tmpfs HLS ◄── ffmpeg -c copy + AES-128 (control)
                         └─ every playlist/segment/key request authorised by control
```

- **No transcoding.** Browsers send H.264 (High preferred) and ffmpeg only repackages it, so 4K costs almost no CPU.
- **Per-player ingest tokens.** These are 256-bit, stored only as hashes, and can be revoked or rotated instantly. Revoking kicks the live session.
- **Per-viewer PD tokens.** Each token covers one player or all players, can be given an expiry, and is revocable. Keys rotate every 10 minutes and are served only to valid viewer tokens.
- **Admin.** Password (scrypt) plus TOTP, `__Host-` session cookies, CSRF tokens and an exact-Origin check.

## Deploy (Ubuntu 22.04/24.04, Docker CE)

1. DNS: point `cam.isec.net.cn` (A/AAAA record) at the server.
2. Firewall: `sudo deploy/ufw.sh`. This opens 22 (rate-limited), 80, 443/tcp+udp and 8189/tcp+udp.
3. Run `deploy/init.sh`. It asks for the domain, the Let's Encrypt email and the server's public IP, then writes `.env` with random secrets (mode 600).
4. `docker compose up -d --build`. Caddy obtains the certificate automatically.
5. Create the admin:
   ```sh
   docker compose exec control node dist/cli.js create-admin sean
   ```
   Type the password (12+ characters) and press Enter. Add the printed secret to your authenticator app.
6. Open `https://cam.isec.net.cn`, sign in, and add players.

### Daily use

| Who | What |
|---|---|
| Admin | **Add player** gives a link `https://cam.isec.net.cn/p/#…`, shown once. Send it privately. **Rotate** issues a new link and kicks the old one. **Remove** revokes the link. |
| Player | Open the link in Chrome, Edge, Safari or Firefox, allow the camera, and press **Go live**. The page shows the resolution, fps and bitrate actually sent, and why quality is limited (CPU or upload) if it is. |
| PD | **Add PD access** gives a base URL `https://cam.isec.net.cn/hls/<viewer-token>/`. Each player is `<base><stream>/index.m3u8`, as shown in admin. Use it as an OBS *Media Source* or a vMix *Stream* input. |

Latency is about 4–8 s (2 s segments, 6 in the playlist). Video only: player cams carry no audio.

## Security notes

- Published ports are only **80, 443 and 8189**. Docker-published ports bypass UFW, which is why nothing else is published. The MediaMTX API and RTSP are internal only, and both require control's credentials.
- Internal endpoints (the MediaMTX auth hook, HLS `forward_auth` and the key server) listen on a separate port (3001) that Caddy never routes. `/internal/*` returns 404 publicly.
- All containers run read-only with `cap_drop: ALL` and `no-new-privileges`. Control and MediaMTX run as non-root. Memory and pid limits are set.
- HLS keys live in the control volume, never under the web root. Segments live on tmpfs and are never written to disk.
- Player tokens travel in the URL **fragment**, which is never sent to the server. They are then sent as a WHIP `Bearer` header. The player page removes the token from the address bar so it can't leak in a screen share.
- HTTP compression is off, which avoids BREACH-style attacks on pages that carry CSRF tokens. There are no Caddy access logs, because PD URLs contain viewer tokens.
- Back up the `control_data` volume (the SQLite database). Losing it just means re-issuing links.

## Development

```sh
cd control && npm ci && npm test        # unit + integration (set MEDIAMTX_BIN to a mediamtx binary for the packager test)
e2e/run.sh                              # full stack on https://localhost + Chromium fake 4K camera
```
Behind a TLS-intercepting proxy, build with `EXTRA_CA=/path/ca.pem e2e/run.sh`. The CA is used only during the build.
