# Direct delivery: design

> Superseded in whole or part by [Direct only](2026-12-25-direct-only-design.md): the server no longer carries video.

## Intent
Sean asked for camera video that goes "end-to-end, or side-to-side without going through the server, or the server may just be an stun tunnel", with "good, consistent options", and earlier reported delay in the feed. HLS runs 6–10 s behind live because segments are 2 s long and players buffer several. A PD cutting between cameras needs well under a second.

## Goals
- The player's browser sends video straight to the PD's browser source. The server only introduces the two (signalling) and tells each its public address (STUN).
- One setting with three options, one live link format, and automatic fallback, so the PD never has to know which path is in use.
- Everything that is true of HLS access stays true: scoped, revocable, expiring PD tokens; revoking cuts the picture within seconds.
## Non-goals
TURN, SFU/simulcast, audio, recording, direct delivery into HLS-only clients (vMix stream input, VLC).
## Anti-goals
A third-party STUN/signalling dependency; exposing player IP addresses without the admin choosing to; a direct failure that leaves the PD with a black frame when the server could have carried the picture.

## Research that shaped this
- VDO.Ninja is the established prior art: browser to browser, viewed in an OBS Browser Source, with a separate encode per viewer (its docs: CPU bound). So views per player must be capped.
- No study found covers Chinese carrier networks. A large measurement on IPFS reports about 70% success (±7.1%) for hole punching ([DCUtR study](https://arxiv.org/abs/2604.12484)), and symmetric carrier NAT is worse. A fallback is therefore essential, not optional.
- TURN would relay encrypted packets through our server. Our MediaMTX already receives the camera, so reading it back over WebRTC (WHEP) gives the same reach and delay without another exposed service.
- Direct WebRTC reveals each side's IP address to the other. For esports players that is a denial-of-service risk, so it is off until an admin turns it on.
- MediaMTX 1.15.5 only consumes STUN, it does not serve it. We found no reliable evidence on how public STUN servers behave from mainland China, so we run our own instead of depending on one.
- Verified by experiment: MediaMTX passes a WHEP reader's Bearer token to the auth hook as `token`, and the hook's `id` equals the session id in `/v3/webrtcsessions/list`, so a reader can be tied to a PD token and kicked.

## Approaches
1. **Player's browser answers a WHEP-shaped request; server relay as fallback (chosen).** The viewer makes the same HTTP exchange for direct and relay; only the URL differs.
2. TURN fallback (coturn): another public service with credentials and wide port ranges, and it doubles as an open target. Rejected.
3. WebSocket signalling: needs a dependency and separate auth handling. Long-polling plus state reconciliation is enough for ≤36 players. Rejected.

## The setting: Delivery
Site-wide, stored in SQLite, changed in the admin. Values and labels:

| Value | Label | Player uploads | Live view uses | HLS / playlist |
|---|---|---|---|---|
| `server` (default) | Through the server | to the server | relay, then HLS | on |
| `both` | Direct, with server backup | to the server, plus one per direct view | direct, then relay, then HLS | on |
| `direct` | Direct only | one per direct view | direct | off |

In `direct` the server refuses publishing and kicks publishers, so video cannot reach it. A change applies to live cameras within about 10 s, without reloading the player page.

## Live view
`/grid/#<pd-token>` shows every camera in scope (as today). `/grid/#<pd-token>/<stream>` shows one camera, full frame with no caption, for one OBS Browser Source per player. Each feed tries its available paths in order; on failure it moves to the next, then starts over. While on a lower path it tries the better ones in the background and switches only once the new picture is playing, so the PD never sees a gap and never stays on a slow path after a short fault. A caption in the grid names the path in use: Direct, Relay or HLS. A lost connection to the control service does not stop pictures already playing. A single view keeps playing while hidden, so OBS scene switches are instant.

## Signalling protocol
- Viewer: `POST /api/direct/:stream`, `Authorization: Bearer <pd-token>`, `application/sdp` offer (non-trickle) → `201`, `Location: /api/direct/:stream/:id`, SDP answer. `403` no access, `404` direct unavailable or player not live, `503` view limit reached or refused, `504` player did not answer in 10 s. `DELETE` on the Location ends it.
- Player, while live and in every mode: `POST /api/player/direct` `{ token, tab, start, delivery, have }`, held up to 10 s → `200 { delivery, offers: [{ id, sdp }], keep: [id] }`. `keep` is the complete list of permitted views; the page closes every other one. It returns at once when there is an offer not in `have`, when `have` holds an id the server no longer permits, or when `delivery` differs. `404` link no longer valid. `409` the link went live in another tab or device. `stop: true` ends the station.
- Player answer: `POST /api/player/direct/answer` `{ token, id, sdp }` or `{ token, id, refuse: true }` → `204`, `404` if unknown.
- State, not events: a lost response can never leave a revoked view running. An answered view missing from `have` is removed.
- If the page cannot reach control, it keeps its views for 60 s, then closes them, because permission can no longer be checked.
- Limits: 4 views per player at the server; the page accepts 2 on phones and 4 on computers.

## Enforcement
Once a second, independently of MediaMTX's health, control drops direct views and kicks relay readers whose PD token is revoked, expired or out of scope, or whose delivery mode no longer allows them; and drops stations whose player was removed, replaced or given a new link. Relay readers unknown to control (after a restart) are kicked and reconnect.

## Trust
Direct video is DTLS-SRTP between the two browsers, so the server never holds the keys. The server does pass the certificate fingerprints, so it is trusted not to tamper with signalling. State this plainly; do not claim protection from a compromised server.

## STUN
A 1-file Binding responder on UDP 3478 in its own container: same image, no secrets, read-only, non-root. It answers only well-formed Binding requests, with only XOR-MAPPED-ADDRESS, so it cannot amplify. `STUN_URLS` overrides the advertised servers.
