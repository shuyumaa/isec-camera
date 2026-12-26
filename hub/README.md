# Hub (prototype)

Every page and OBS source that shows a camera is another upload for the player. The hub is a small program for the PD's computer. It receives each camera once and shares it with everything on that computer: OBS, the grid, recording and clips.

**It is a prototype.** Try it in a rehearsal, not on a match day. It hasn't run on Windows, in OBS, or with a phone or a real network yet.

## Try it

Build it with [Go](https://go.dev/dl/), here for a PD on Windows:

```bash
cd hub && GOOS=windows GOARCH=amd64 go build -o isec-hub.exe .
```

1. Start `isec-hub.exe`. For another site, add `-site https://cam.example.com`.
2. Open the PD link with `http://localhost:8787` in place of `https://cam.isec.net.cn`.
3. Copy the OBS scenes and the links from that page. They go through the hub while it runs.

If it stops, those sources stop too. The ordinary links still work, so keep the ordinary scenes in OBS as well.

## How it works

It serves the site on `localhost` and answers for it only when a page asks to watch. The first page opens one view of that camera, with the PD's own access. Later ones get the same packets. Nothing is decoded or stored.

- It listens on this computer only and needs no admin sign-in. It passes on no cookies.
- A view is shared only within one PD access, so the site still decides about each. Revoking the access or hiding a camera ends it here as well.
- The player sends the small picture while that is enough for every page, else the full one.

## Measured

In Chromium on Linux, with the player, the server and the hub on one computer (4 cores), 480p at 1.2 Mbps:

| | Direct | Through the hub |
|---|---|---|
| Uploads for three pages | 3 | 1 |
| Delay from camera to screen, median | 30 ms | 33 ms |
| First picture | 0.6 s | 1.9 s, then 0.5 to 1 s for the next pages |

The hub took 4% of a processor core for one camera on three pages, and 13% for four cameras on twelve.

## Not done

- When the way to the player breaks, the hub starts a new view, where a page would repair its own and hold the last picture.
- It never moves to a better way on a bad network, as a page does.
- A page that crashes is noticed after about half a minute.
- It isn't signed, so Windows warns when it starts.
