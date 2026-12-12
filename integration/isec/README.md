# ISEC site → camera server integration

Two files to copy into the ISEC repo (`shuyumaa/isec`); paths mirror that repo. This session could only read
that repo, so it is a kit, not a merged change.

| File | What it does |
|---|---|
| `src/server/camera.ts` | Signed client: `sendMatchToStation(match, n)`, `getStation(n)`, `lineup(teamSlug)` |
| `src/pages/api/admin/camera/[station].ts` | Admin-only endpoint the match admin page calls |

Set in the ISEC server's environment:

```
CAMERA_ORIGIN=https://cam.isec.net.cn
CAMERA_SECRET=<ISEC_SECRET from the camera server's .env>
```

## How it maps data (no manual entry)

* A **station** is a physical camera position set: 1–9 (three concurrent matches use 1–3).
* `POST /api/admin/camera/2 {"match":"<id>"}` puts the match's team A on seats `M2-A1…A6` and team B on `M2-B1…B6`.
  Players are the team's active roster in lineup order (`Player.order`), max 6 each (5 + sub).
* Each seat has a **fixed HLS URL** on the camera server. When a substitute comes in, or the next match is sent
  to the same station, the seat's PD input in OBS/vMix stays the same: only the person behind it changes.
  The previous occupant's link stops working immediately.
* Re-sending the same match changes nothing (links stay valid), so it is safe to press twice.
* The response carries every player's camera link and a QR code (SVG). Show them on the match admin page, or
  on a "camera check-in" page at the venue: players scan the QR with their phone or open the link on a PC.

Suggested UI on `/admin/matches/<id>/`: a "Camera station" select (1–9) and a "Send to cameras" button that
POSTs, then renders the returned seats as a grid of name + QR (`innerHTML` of the SVG is safe: it comes from
the camera server's encoder; or render it as `<img src="data:image/svg+xml,…">`).

## The wire protocol (for other clients)

`PUT|GET /api/isec/v1/stations/{1-9}` with headers `x-isec-timestamp` (unix seconds, ±300 s),
`x-isec-nonce` (16–64 chars `[A-Za-z0-9_-]`, single use) and `x-isec-signature` =
hex HMAC-SHA256(`ISEC_SECRET`, `METHOD\nPATH\nTIMESTAMP\nNONCE\nsha256hex(body)`).
Body: `{"match":"id","teams":{"A":{"slug","name"},"B":{…}},"players":[{"ref":"slug","name":"nick","side":"A","order":1}]}`.
