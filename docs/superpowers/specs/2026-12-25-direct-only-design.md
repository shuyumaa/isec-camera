# Direct only: design

Supersedes [Direct delivery](2026-12-25-direct-delivery-design.md) and the server video parts of [ISEC Camera](2026-12-12-isec-camera-design.md).

## Decision
Sean, 25 December 2026: "make sure you've put end-to-end encryption, eliminate and remove server-hosting, only end-to-end options available". Video goes from the player's browser to the PD's browser and nowhere else. MediaMTX, ffmpeg, HLS, its keys and playlists, the relay and the Delivery setting are removed. There is nothing to configure.

## What the server still does
1. Serves the pages and signs admins in.
2. Checks links and access, and passes one offer and one answer between the two browsers.
3. Answers STUN Binding requests on UDP 3478, so each browser learns its public address.
4. Takes lineups from isec.net.cn.

It has no media port, no media process and no code that can receive video.

## What this costs
- If the two networks cannot open a direct connection, there is no picture. A large measurement of hole punching reports about 70% success (±7.1%) between arbitrary home networks ([study](https://arxiv.org/abs/2604.12484)). A PD machine with a public address, or both sides on one venue network, does far better.
- HLS links and playlists no longer exist. OBS and vMix open the live view as a browser source.
- Each open view is another upload from the player, about 6 Mbps at 1080p. The limits stay: 4 views per player, 2 on phones, 3 per PD access.
- Anyone with PD access to a player can see that player's IP address, and the player can see theirs.
- A TURN relay would restore reach. It would carry packets it cannot decrypt, but the video would pass through a server again, so it is left out until Sean asks for it.

## Encryption
WebRTC encrypts media with DTLS-SRTP. The keys are made in the two browsers and never leave them. Signalling runs over HTTPS. The server refuses any offer or answer that is not exactly one DTLS-SRTP video stream with a SHA-2 certificate fingerprint; that also rules out simulcast, which would let a viewer push a player past their bitrate limit.

The server serves the page code and passes the fingerprints, so it is trusted not to tamper with them. A compromised server could do so. Do not claim otherwise.

## Closing a view
Either side can be a page that ignores the rules, so both sides enforce access.
- The player's page closes every view the server no longer lists (within about a second), and all of them after 60 s without the server.
- `/api/grid` gives each feed an opaque `version` that changes when the camera link is replaced or the seat gets another player. The live view closes the old connection when it changes, or when the feed disappears. It checks every 4 s.

## Failure messages
Direct only makes "the networks can't connect" the main failure, so both sides say it: the live view in the tile, the player's page as advice to change networks. In OBS a single view shows no text at all.

## ISEC API
Each seat returns `stream` in place of `hls`, and a station returns `viewBase` in place of `hlsBase`. The ISEC site must not depend on the old fields.
