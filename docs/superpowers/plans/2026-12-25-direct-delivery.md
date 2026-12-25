# Direct Delivery Implementation Plan

> Historical. The server video parts were removed: see [Direct only](../specs/2026-12-25-direct-only-design.md).

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Camera video can go straight from a player's browser to the PD's browser source, with automatic fallback to a low-delay server relay and then HLS, behind one admin setting.

**Architecture:** The viewer makes a WHEP-shaped HTTP exchange. For direct views control hands the offer to the player's page through a long poll and returns its answer; for the relay the same exchange goes to MediaMTX. A once-a-second sweep enforces revocation for both. A tiny STUN responder runs in its own container.

**Tech Stack:** Node 22, TypeScript, Fastify 5, node:sqlite, vitest, vanilla ES modules in the browser, Caddy, MediaMTX 1.15.5, Docker Compose, Playwright e2e.

**Spec:** `docs/superpowers/specs/2026-12-25-direct-delivery-design.md`

## Global Constraints

- No new runtime dependencies. No inline JS or CSS (strict CSP). Pages stay under 50 KB of JS+CSS+HTML excluding fonts and hls.js.
- Delivery values are exactly `server`, `both`, `direct`; default `server`. Path values are exactly `direct`, `relay`, `hls`.
- Never log tokens, SDP or client IP addresses. Tokens are compared by hash with the existing `hashToken`/`isToken` helpers. All admin writes use `requireAdmin` + CSRF as existing routes do.
- Every new response that carries SDP, access state or tokens sends `Cache-Control: no-store`.
- Player page strings exist in both `en` and `zh-CN`. The character "·" is not used anywhere in the UI. Use they/them for players.
- Match the existing code style: compact, comments only for non-obvious reasons. Existing behaviour in `server` mode, HLS URLs, playlists and the ISEC API must not change.
- Tests live in `control/test`, run with `npm test` in `control/`; use `test/helpers.ts`. Build with `npm run build`.

## Review Focus

- The PD's network blocks UDP or the direct path never connects: the feed must reach the relay without anyone acting (Task 2, `next path` tests; Task 4 e2e).
- A PD token is revoked while the player's poll is in flight or its response is lost: the view must still end (Task 1, reconciliation tests).
- The same player link goes live on two devices: the newer wins, the older stops and says why (Task 1 `409` test; Task 2 string).
- Delivery changes while cameras are live: cameras follow without a reload and no upload to the server survives in `direct` (Task 1 kick test; Task 4 e2e).
- Control restarts or the network blips mid-match: pictures already playing stay up through a short outage (Task 2 grace test).

---

### Task 1: Server: setting, broker, STUN, routes, enforcement, deployment

**Files:**
- Create: `control/src/direct.ts`, `control/src/stun.ts`, `control/src/stun-server.ts`, `control/src/routes/direct.ts`
- Modify: `control/src/{db,app,config,internal,mtx,live,server}.ts`, `control/src/routes/{admin,lineup,public}.ts`, `docker-compose.yml`, `docker-compose.ipv6.yml`, `deploy/{Caddyfile,ufw.sh}`, `.env.example` if present
- Test: `control/test/{direct,stun,delivery}.test.ts`; update `lineup.test.ts`, `hook.test.ts`, `live.test.ts`

**Interfaces — Produces:**
```ts
export type Delivery = 'server' | 'both' | 'direct';                         // db.ts
db.delivery(): Delivery; db.setDelivery(d: Delivery): void;                  // table settings(key PRIMARY KEY, value)
// existing: db.viewerAllows(hash, stream), db.playerByTokenHash(hash), db.playerByStream(stream)
// direct.ts
export const MAX_VIEWS = 4, HOLD_MS = 10_000, ANSWER_MS = 10_000, STATION_TTL_MS = 15_000;
export class DirectError extends Error { code: 403 | 404 | 503 | 504 }
export function createDirect(opts?: { holdMs?: number; answerMs?: number; ttlMs?: number }): {
  poll(p: { stream: string; player: string; tab: string; start: boolean; have: string[]; changed(): boolean; signal?: AbortSignal }): Promise<{ offers: { id: string; sdp: string }[]; keep: string[] } | 'replaced'>;
  offer(stream: string, viewerHash: string, sdp: string): Promise<{ id: string; sdp: string }>;   // rejects DirectError
  answer(stream: string, player: string, id: string, sdp: string | null): boolean;                // null = refuse → offer rejects 503
  end(id: string, viewerHash: string): boolean;
  leave(stream: string, tab: string): void;
  online(stream: string, now?: number): { since: number; player: string; views: number } | undefined;
  sweep(ok: { station(stream: string, player: string, since: number): boolean; view(viewerHash: string, stream: string): boolean }, now?: number): void;
  drop(stream: string): void; wake(): void;   // wake: re-evaluate every held poll (delivery changed)
}
// stun.ts
export function stunReply(msg: Buffer, address: string, port: number): Buffer | null;
export function startStun(port: number): Promise<{ port: number; close(): Promise<void> }>;
// mtx.ts
readers(): Promise<{ id: string; stream: string }[]>;  // GET /v3/webrtcsessions/list?itemsPerPage=1000, state==='read'
kickSession(id: string): Promise<boolean>;
// app.ts
Config.stun: string[]; Ctx.direct: ReturnType<typeof createDirect>;
Ctx.readers: Map<string, { hash: string; stream: string; at: number }>;
```
HTTP, as the spec's Signalling section, plus:
- `POST /api/delivery` (admin, CSRF) `{ delivery }` → `200 { delivery }`, `400` otherwise; then `ctx.direct.wake()`.
- `GET /api/status` adds `delivery`. A player with no server feed whose station is online while delivery ≠ `server` gets `live: { since, bytesReceived: 0, bitrateKbps, codec: '', packaging: false, direct: true, width?, height?, fps? }`, from `ctx.reported` (reports gain an optional integer `kbps`, 0–100000).
- `GET /api/grid` → `{ delivery, stun, feeds: [{ stream, name, paths }] }`. `paths` in order: `direct` if delivery ≠ `server` and station online; `relay` if delivery ≠ `direct` and in `ctx.live`; `hls` if also `packaging`. The old `status` field goes.
- `POST /api/player/session` adds `delivery` and `stun`.

- [ ] **Step 1: Failing tests, `stun.test.ts`.** `stunReply` on a 20-byte Binding request (`0001 0000 2112a442` + 12-byte id) from `203.0.113.7:54321` returns type `0x0101`, the same cookie and id, and one XOR-MAPPED-ADDRESS attribute that decodes to that address; same for `2001:db8::7`; returns `null` for a short packet, wrong cookie, a response type, an Allocate request (`0x0003`), and a length field that disagrees with the packet; the reply is never more than 24 bytes longer than the request. `startStun(0)` answers over a real UDP socket.
- [ ] **Step 2: Run, see them fail; implement `stun.ts`** (`node:dgram`, udp4 and udp6 with `ipv6Only`; ignore udp6 bind failure where IPv6 is absent) **and `stun-server.ts`** (port from `STUN_PORT ?? 3478`, exits on SIGTERM); run, pass, commit.
- [ ] **Step 3: Failing tests, `direct.test.ts`** (use small `holdMs`/`answerMs`): offer with no station → 404; offer wakes a held poll and resolves with the answer; unanswered → 504 and the id leaves `keep`; refuse → 503; fifth view → 503; poll with `have` containing an unknown id returns immediately with it absent from `keep`; an answered id missing from `have` is removed and frees a slot; an offered id is not redelivered once in `have`; `end` with another viewer's hash → false and the view stays; `sweep` with `view` false makes a held poll return without that id; `sweep` with `station` false drops the station and rejects pending offers; a second tab with `start: true` makes the first tab's held poll resolve `'replaced'`, and its next poll without `start` too; a station expires `ttlMs` after its last poll ended, not while one is held; abort signal ends a held poll without error; a different `player` on the same stream takes over and ends old views.
- [ ] **Step 4: Run, see them fail; implement `direct.ts`; pass; commit.** Ids are `randomBytes(16).toString('base64url')`.
- [ ] **Step 5: Failing tests, `delivery.test.ts`, through `app.inject`:** default is `server`; `POST /api/delivery` needs admin and CSRF and rejects unknown values; the full exchange viewer offer → player poll → player answer → 201 with Location; viewer without scope → 403, delivery `server` → 404; body not starting `v=0` → 400, over 32 KB → 413; unknown player token on poll → 404; token revoked while a poll is held → that poll answers 404; `/api/grid` paths in all three modes; `/api/status` direct-only `live` object; the hook: WHEP read allowed for an in-scope PD token and recorded in `ctx.readers`, denied out of scope, denied in `direct`, denied at 6 readers for the same token and stream; publish denied in `direct`; RTSP packager read unchanged; one poll pass kicks publishers in `direct`, kicks readers whose token was revoked, and kicks unknown readers; the direct sweep still runs when the MediaMTX API throws.
- [ ] **Step 6: Run, see them fail; implement; pass; commit.** Notes: accept `application/sdp` only on `POST /api/direct/:stream` with `bodyLimit` 32 KB on both SDP routes; limiters `poll` 120/min per player and `offer` 240/min per PD token, unknown tokens by `ipKey`; the held poll must re-check the token after waking; the sweep runs in `startPoller` in its own try, before the MediaMTX call; `readers` map entries absent from MediaMTX's list are pruned after 15 s; `ctx.onRevoke` in `server.ts` also calls `ctx.direct.drop(stream)`; `Config.stun` comes from `STUN_URLS` (comma-separated, each `stun:host[:port]`, else throw) or defaults to `stun:<PUBLIC_ORIGIN hostname>:3478`; Fastify's `requestTimeout` must not cut the 10 s hold.
- [ ] **Step 7: Deployment.** Compose service `stun`: `<<: *hardening`, image `isec-camera-control:local`, `command` running `dist/stun-server.js`, `ports: ["3478:3478/udp"]`, no secrets, `user: node`, `mem_limit: 128m`, `pids_limit: 64`, `cpus: "0.25"`, address `172.30.0.13` (`fd30:ca3e::13` in the IPv6 file), `depends_on: [control]`. Pass `STUN_URLS: ${STUN_URLS:-}` to control. Caddy: the WHIP matcher becomes `/(whip|whep)`. `ufw.sh`: allow `3478/udp` and correct its comment. Validate with `docker compose config` and `caddy validate`. Commit.

### Task 2: Browser: live view and player page

**Files:**
- Create: `control/public/watch.js`, `control/public/direct.js`
- Modify: `control/public/{grid.js,grid.css,player.js,player-i18n.js}`
- Test: `control/test/watch.test.ts`

**Interfaces — Consumes:** Task 1's HTTP. `sortCodecs` from `player-core.js`.
**Produces:**
```js
// watch.js
export const nextPath = (paths, current) => string | undefined // the path after `current` in `paths`, wrapping; first when current is absent; undefined when empty
export function parseLink(hash) // '#tok' | '#tok/stream' → { token, stream } | null (43-char token, 12-char stream)
export async function watch({ url, token, stun, video, onFail }) // POST offer, play; resolves { close } once frames arrive; rejects otherwise; onFail once, later
// direct.js
export function createSharer({ token, stun, limit, track, tune, onDelivery, onViews, onEnd }) // { start(), stop(), senders() }
export const GRACE_MS = 60_000;
```

- [ ] **Step 1: Failing tests** for `nextPath`, `parseLink`, and `createSharer` with injected `fetch`, `RTCPeerConnection` and clock: closes a view absent from `keep`; refuses past `limit`; keeps views through a 59 s outage and closes them after 60 s; calls `onEnd('revoked')` on 404, `onEnd('replaced')` on 409; calls `onDelivery` when the mode changes; sends `stop: true` on `stop()`; waits 2 s after a 429.
- [ ] **Step 2: Implement `watch.js`.** One `recvonly` video transceiver, codecs by `sortCodecs`, `iceServers: [{ urls: stun }]`, gathering capped at 1500 ms. Fail when: response ≠ 201, no frame within 8 s, state `failed`/`closed`, `disconnected` for 3 s, or no new decoded frame for 5 s. `close()` sends DELETE to a same-origin Location only.
- [ ] **Step 3: Implement `direct.js`.** One loop, one poll in flight. For each offer: record the id, then `setRemoteDescription`, attach the track to the offered transceiver (`sendonly`), `tune(sender)`, answer, gather capped at 1500 ms, post. Close on `failed`.
- [ ] **Step 4: `grid.js`:** use `paths`; HLS code stays as the `hls` path; caption gains the path name (`Direct`, `Relay`, `HLS`); keep tiles when `/api/grid` fails and show the notice only when nothing is playing; stop a tile only when it leaves the lineup or has no paths and its current path has failed; single view (`parseLink().stream`): no caption, no gap, transparent page, does not stop when hidden, status text hidden when `window.obsstudio` exists. Store the stream with the token in `sessionStorage`.
- [ ] **Step 5: `player.js`:** publish by WHIP only when delivery ≠ `direct`; run the sharer whenever live, in every mode; follow `onDelivery`; camera switches and `applyEncoding` cover every sender; in `direct`, state is Live once the poll succeeds, with `waiting` shown while there are no views; stats come from the WHIP connection or, without one, the first view, or the track settings when there is none, and include `kbps`; `replaced` stops and explains. New strings: `waiting` "You’re live. The production team hasn’t opened your camera yet." / "已就绪，导播尚未打开你的画面。"; `replaced` "This link went live on another device. Press Go live to use this one." / "此链接已在另一台设备上开播。如需使用本设备，请点击“开始直播”。"
- [ ] **Step 6:** `npm test`, `npm run build`, then load both pages in Chromium against a locally run control (no console errors). Commit.

### Task 3: Admin: Delivery and output choice

**Files:** Modify `control/public/{admin.js,board-core.js,style.css}`, `control/src/views/pages.ts`; Test `control/test/lineup.test.ts` or the file that already covers `board-core`.

**Interfaces — Consumes:** `/api/status.delivery`, `live.direct`, `POST /api/delivery`; link formats `/grid/#<token>` and `/grid/#<token>/<stream>`.

- [ ] **Step 1: Failing tests:** `feedStatus` gives `Live` for `live.direct` with 1080p30, `Low resolution` for 640×480, and never `HLS stalled`; `filterPlayers` counts it as live.
- [ ] **Step 2: Delivery dialog,** opened by a `Delivery` button beside `PD access`, same dialog pattern. Three radios, label then description:
  - **Through the server**: "Works on every network. Players upload once."
  - **Direct, with server backup**: "Lowest delay. Video goes straight from the player to the PD, and the server takes over if that fails. Players upload twice or more while a live view is open."
  - **Direct only**: "Video never reaches the server. HLS links and playlists stop working, and there is no picture if two networks can’t connect directly."
  - Note under them: "Direct delivery shows a player’s IP address to anyone with PD access to that player."
  - Button `Save delivery`; when any camera is live it arms first with `Switch N live cameras?` (existing `confirmAction` pattern). Toast `Delivery saved`.
- [ ] **Step 3: Output choice.** A select `Output` (`aria-label="Link type"`) beside the PD access select: `Live view` (default) and `HLS`. It drives the row button (`Copy live` / `Copy HLS`) and copy-all (`Copy 10 live URLs` / `Copy 10 HLS URLs`). In `direct`, `HLS` and `Copy playlist` are disabled and the select falls back to `Live view`.
- [ ] **Step 4:** Screenshots at 1440 and 390 px, light and dark, dialog open and closed; fix what they show. `npm test`; commit.

### Task 4: End-to-end proof and docs

**Files:** Modify `e2e/stack.e2e.cjs`, `e2e/run.sh` if needed, `README.md`, `DESIGN.md`, `integration/isec/README.md`.

- [ ] **Step 1: e2e, added after the existing grid check:** STUN answers on UDP 3478 through the real stack; in `server` mode the live view plays by `relay`; after switching to `both` through the admin UI, a new live view plays by `direct` without reloading the player page; with `/api/direct/**` blocked in the browser it plays by `relay`, and with `whep` blocked too, by `hls`; revoking the PD token stops a direct view and a relay view within 10 s, proven on the sending side (the player page's view count, and MediaMTX's reader list); after switching to `direct`, MediaMTX lists no paths or sessions while the single view keeps advancing, HLS answers 403 or 404, and the admin board says Live; a second page using the same player link makes the first one show the `replaced` text.
- [ ] **Step 2:** `EXTRA_CA=/root/.ccr/ca-bundle.crt e2e/run.sh`: every check passes, twice in a row.
- [ ] **Step 3: Docs.** README: a delivery table, when to choose which, OBS and vMix steps, port 3478, STUN and IP address notes, the trust statement, the 4-view limit and upload cost. DESIGN.md: the dialog and output choice. ISEC README: HLS URLs are off in Direct only. Commit.
