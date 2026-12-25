# ISEC Camera — Design

> Superseded in whole or part by [Direct only](2026-12-25-direct-only-design.md): the server no longer carries video.

## Intent
Players of ISEC (CS2 competition, isec.net.cn) open a browser link, no app, and push their camera (up to 4K where the device allows) to one Ubuntu server. The server outputs one AES-128-encrypted HLS stream per player for the PD to pull into the broadcast. Host: `cam.isec.net.cn`, ports 80/443 + Let's Encrypt.

## Goals
- Per-player ingest tokens, revocable instantly; encrypted in transit; HLS keys released only to authorised viewers.
- High performance: no transcoding (H.264 `-c copy` repackage), fast admin UI.
- Hardened: containers, rate limits, strict CSP, minimal exposed ports.
## Non-goals
Transcoding ladders, recording/VOD, multi-server scaling, integration into the isec Astro site (linking only).
## Anti-goals
Anything that re-encodes 4K per stream; secrets in URLs of the *ingest* path beyond the single-stream token; admin reachable without strong auth.

## Constraints
OBS/vMix browser sources cannot send headers, so viewer (PD) access uses a per-viewer token in the playlist/key URL. Single server, Docker Compose.

## Approaches
1. **Caddy + MediaMTX + Node control service + ffmpeg packager (chosen).** MediaMTX gives mature WHIP ingest; Node does auth/admin/keys; ffmpeg `-c copy` writes encrypted HLS. Trade-off: several moving parts.
2. MediaMTX alone: no HLS encryption. Rejected.
3. Fully custom WebRTC (pion/mediasoup): more code and risk, no gain. Rejected.

## Architecture
- **caddy**: TLS (auto LE), HTTP/2/3, rate limits, security headers; routes `/` admin+player pages and API to `control`, `/whip/*` to MediaMTX, `/hls/*` to static packager output (after `forward_auth` to control).
- **mediamtx**: WHIP ingest (UDP/TCP 8189 ICE-mux published), auth via HTTP callback to control; RTSP/RTMP/SRT/API disabled; ffmpeg reads from it on the internal network.
- **control** (Node 22, TypeScript, SQLite): admin login (password+TOTP, argon2id, signed sessions, CSRF), player CRUD, token issue/revoke/rotate, viewer tokens for PD, MediaMTX auth hook, AES key endpoint (key rotated periodically, served only to valid viewer tokens), packager supervisor (spawns ffmpeg per live stream), live stats.
- **Player page** `/p/<token>`: getUserMedia at the best supported resolution (4K→1440p→1080p→720p fallback), H.264 preferred, high maxBitrate via sender params, WHIP publish, reconnect, preview, achieved-resolution/bitrate readout.
- **Admin UI**: server-rendered HTML, minimal JS, designed with impeccable + frontend-design; players table, live status, copy links, revoke, PD HLS URLs.
- **Ops**: docker-compose, non-root, read-only FS, cap_drop ALL, tmpfs for HLS segments, UFW script, `.env.example`, README deploy guide.

## Left to the builder
Exact ports, ffmpeg HLS flags (fMP4 vs TS segments with AES-128; TS likely for key-info compat), token formats, visual direction details.

## Revision 2 (consolidated brief)

- Quality: default 1080p30 at ~6 Mbps; 720p at ~2.5 Mbps fallback; 4K30 only when the player opts in.
- Phones: web only (iOS Safari 16.4+, Android Chrome). Front/back via `facingMode`; switching uses `replaceTrack` on the live connection; Wake Lock; landscape hint. Player page in English and Simplified Chinese.
- Scale: 3 concurrent matches (~36 players). Server sizing is in the README.
- ISEC: a signed, server-to-server lineup API (`PUT /api/isec/v1/stations/{n}`, HMAC + timestamp + single-use nonce). Seats `M{n}-{A|B}{1-6}` have stable streams, so PD URLs survive substitutions. Links and QR codes are returned to ISEC and shown on the admin board. The ISEC-side kit is in `integration/isec/`.
- TLS: Let's Encrypt by default, or an operator-supplied certificate (`TLS_FILE=tls.own.caddy`).
- Design: switched to Meta's visual language at Sean's request (DESIGN.md lists each token and its source).
