# ISEC Camera Implementation Plan

> Historical. The server video parts were removed: see [Direct only](../specs/2026-12-25-direct-only-design.md).

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Browser-only player camera ingest (up to 4K) to one Ubuntu/Docker server, with per-player AES-128 HLS output for the PD, an admin UI, and hardened defaults.

**Architecture:** Caddy (TLS, rate limits) fronts MediaMTX (WHIP ingest) and a Node/TS `control` service (admin, tokens, MediaMTX auth hook, key server, ffmpeg `-c copy` packager supervisor). HLS segments sit on tmpfs, served by Caddy after `forward_auth` to control.

**Tech Stack:** Node 22, TypeScript, Fastify, better-sqlite3, argon2, otplib, vitest; MediaMTX; ffmpeg; Caddy 2; Docker Compose.

**Spec:** `docs/superpowers/specs/2026-12-12-isec-camera-design.md`

## Global Constraints
- Host `cam.isec.net.cn`, Let's Encrypt via Caddy on 80/443; WHIP ICE on one UDP+TCP port (8189).
- No transcoding: H.264 in, `-c copy` out; HLS AES-128, keys only via `/key/<stream>` with a valid viewer token.
- Admin: argon2id password + TOTP, CSRF, `HttpOnly; Secure; SameSite=Strict` cookies.
- Containers: non-root, read-only FS, `cap_drop: ALL`, `no-new-privileges`; only 80/443/8189 published.
- Admin UI is server-rendered HTML with minimal JS, no framework.

## Review Focus
- Revoked/expired player token publishes anyway (must be rejected at MediaMTX auth hook, and kick live session).
- Viewer token for stream A fetches key/segments of stream B (must 403).
- Device refuses 4K (getUserMedia OverconstrainedError) → page falls back down the ladder, never dead-ends.
- Path traversal / odd stream names in `/hls/..` and token path (`../`, unicode, very long) → 400/404.
- Brute-force on admin login and token guessing → rate-limited, constant-time compares.

## File Structure
- `control/src/db.ts` schema+queries; `tokens.ts` generate/hash/verify; `auth.ts` admin login/TOTP/sessions/CSRF; `keys.ts` key rotation + key-info files; `packager.ts` ffmpeg supervisor; `routes/{admin,player,hook,key,hls-auth}.ts`; `views/*.ts` HTML templates; `server.ts`.
- `control/public/player.js`, `admin.js`, `style.css`.
- `deploy/Caddyfile`, `deploy/mediamtx.yml`, `docker-compose.yml`, `deploy/ufw.sh`, `.env.example`, `README.md`.

### Task 1: Scaffold + DB + token primitives
**Files:** Create `control/package.json`, `tsconfig.json`, `src/db.ts`, `src/tokens.ts`; Test `control/test/tokens.test.ts`
**Interfaces:** Produces `newToken(): {token:string; hash:string}` (32 random bytes base64url, SHA-256 hash), `verifyToken(token:string, hash:string): boolean` (timingSafeEqual); `db.players`, `db.viewerTokens` tables (id, name, stream, tokenHash, revokedAt, expiresAt).
- [ ] Write failing tests: `newToken` entropy/length 43; `verifyToken` true/false; wrong-length input returns false without throwing.
- [ ] Run `npx vitest run` → FAIL. Implement; run → PASS.
- [ ] Commit.

### Task 2: Admin auth
**Files:** Create `src/auth.ts`, `routes/admin-auth.ts`; Test `test/auth.test.ts`
**Interfaces:** Produces `hashPassword/verifyPassword` (argon2id), `verifyTotp(secret, code)`, Fastify preHandler `requireAdmin`, CSRF token check `requireCsrf`; login rate limit 5/min/IP.
- [ ] Tests: wrong password 401; correct password without TOTP 401; valid both sets cookie flags; POST without CSRF 403; 6th attempt/min → 429.
- [ ] Implement; run; commit.

### Task 3: Player CRUD + ingest hook
**Files:** Create `routes/admin.ts`, `routes/hook.ts`; Test `test/hook.test.ts`
**Interfaces:** Produces admin create/rotate/revoke player (token shown once); `POST /internal/mediamtx-auth` (internal network only) allows `publish` to path `live/<stream>` iff token (query `?t=`) verifies for that stream and not revoked; allows `read` only from the packager (shared secret); revoke calls MediaMTX API kick.
- [ ] Tests: valid publish allowed; revoked denied; token for other stream denied; `../x`/overlong names denied; read without secret denied.
- [ ] Implement; run; commit.

### Task 4: Keys + packager + viewer auth
**Files:** Create `src/keys.ts`, `src/packager.ts`, `routes/key.ts`, `routes/hls-auth.ts`; Test `test/key.test.ts`, `test/packager.test.ts`
**Interfaces:** Produces `rotateKey(stream)` (16 random bytes, writes key file + key-info with URI `/key/<stream>?v=<viewerToken placeholder>`; keys rotate every 10 min), `startPackager(stream)/stopPackager(stream)` spawning `ffmpeg -i rtsp://mediamtx:8554/live/<stream> -c copy -f hls -hls_time 2 -hls_list_size 6 -hls_flags delete_segments -hls_key_info_file …` into tmpfs; `GET /key/:stream` and `GET /auth/hls` (Caddy forward_auth) return 200 only for viewer token bound to that stream.
- [ ] Tests: key endpoint 403 for other stream's viewer token, expired, revoked; packager integration test with `ffmpeg testsrc` publishing to a local MediaMTX produces `.m3u8` containing `#EXT-X-KEY:METHOD=AES-128` and segments that fail to decode without the key and decode with it.
- [ ] Implement; run; commit.

### Task 5: Player page
**Files:** Create `routes/player.ts`, `public/player.js`; Test `test/player.test.ts` (unit tests for ladder logic), Playwright smoke with fake media.
**Interfaces:** `GET /p/:token` (token validated; invalid → generic 404); `player.js` exports `pickConstraints(ladder, caps)`: 4K→1440p→1080p→720p, 60fps then 30; WHIP publish with H.264 preferred, `maxBitrate` set per resolution (4K 25 Mbps, 1080p 8 Mbps), auto-reconnect with backoff, shows achieved res/bitrate.
- [ ] Tests: ladder falls through on OverconstrainedError to 720p; Chromium `--use-fake-device-for-media-stream` publishes to MediaMTX and admin sees live.
- [ ] Implement; run; commit.

### Task 6: Admin UI (impeccable + frontend-design)
**Files:** Create `views/*.ts`, `public/admin.js`, `public/style.css`
- [ ] Invoke `impeccable` and `frontend-design`; build players table (live badge, res/bitrate/uptime, copy player link, copy PD HLS URL, rotate, revoke), login, TOTP setup. Strict CSP-compatible (no inline JS/CSS), total page weight < 50 KB.
- [ ] Playwright screenshots desktop+mobile; Lighthouse perf ≥ 95; commit.

### Task 7: Deploy + hardening
**Files:** Create `docker-compose.yml`, `deploy/Caddyfile`, `deploy/mediamtx.yml` (RTSP internal only, RTMP/SRT/HLS/API off from outside), `deploy/ufw.sh`, `.env.example`, `README.md`, `control/Dockerfile`
- [ ] Caddy: HSTS, CSP, `X-Content-Type-Options`, rate limit on `/p/*`, `/login`, `/key/*`; `/hls/*` behind `forward_auth`.
- [ ] `docker compose config` validates; compose up in sandbox with `tls internal`; end-to-end: fake-camera publish → viewer URL plays with ffprobe through Caddy; bare `/hls/` without token → 403. Commit.

### Task 8: Security review
- [ ] Run `claude-security:claude-security` on the repo; fix every confirmed finding with a regression test; re-run until clean; verification-before-completion; push branch, open draft PR.
