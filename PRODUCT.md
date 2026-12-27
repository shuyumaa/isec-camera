# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users
- **Players** in an ISEC CS2 match. They open a personal link on a laptop or a phone (equally likely) and send their face-cam to the broadcast. Many are teenagers. They set it up once, under match-day pressure, sometimes on a phone on a tripod beside the gaming PC.
- **Admins: Sean plus PD/staff** (several accounts, all equal). On match day they watch who is live and at what quality, send camera links, and copy view links into OBS or vMix.

## Product Purpose
Get every player's camera into the broadcast with no app install and without hurting their game (480p by default, 360p or 720p by choice). Success is that every player is live at a usable resolution before the match, and that nobody outside the production can watch or go live as a player.

## Positioning
Video goes straight from the player's browser to the PD's, encrypted between the two. ISEC's own server introduces them. Where two networks don't allow that, it passes the encrypted packets on and can't read them.

## Operating Context
Match-day production: OBS/vMix on the PD machine, players spread across homes or venues on varied networks, Discord for comms. The admin page sits open on a second screen during the show.

## Capabilities and Constraints
- Server-rendered HTML with vanilla JS, a strict CSP (no inline scripts or styles, no external hosts), and at most 98 KiB of HTML, CSS and JS per page, about 35 KiB compressed (fonts and pictures excluded).
- End-to-end encrypted only. Direct whenever possible, relayed when not. The server never decodes or stores video, and nobody has to choose.
- Player setup: welcome, camera, placement, check, ready. One thing per step, with Tally beside it. The last one tests camera, light, mic, upload and relay, and the board shows who is ready.
- Player check, against the ISEC photo or one an admin added: automatic then an admin, admin only, or off. Asking an admin is always possible.
- Matches: teams and matches synced from ISEC, put on a station, stopped one minute after they finish.
- Invite card: one picture with the player's name, photo, match, QR code and link.
- Settings: player check, VPNs and privacy, admins, server version, updates and logs, latency test, what admins did.
- Player page: camera picker, preview, Go live/Stop, the resolution, frame rate, bitrate and codec actually sent, and plain advice when something limits them.
- Admin: players (status, picture, camera link, replace, remove), PD access (per player, station or all, with optional expiry), and sign-in with a password plus a 6-digit code.
- The player's mic is on while they are live, and they can mute it. The page says that they may be recorded.
- An admin can mute a player or a team and hide a camera. The PD can't: they set up OBS and run the show.
- A camera without a picture shows the player's ISEC photo on air, or the ISEC logo: never an empty box, never an error.
- The PD gets one link with the OBS setup, the scenes and every view: all, a team in a row, one player, or whoever the observer watches in CS2.
- Recording happens in the PD's browser, into a folder they choose.
- VPNs are blocked, with an exception per player.
- PDs practise with made-up players on a free station.
- After a match, a report says whose camera had trouble and why.

## Words
Use the same word everywhere: **player**, **camera link** (the player's), **PD link**, **view link**, **team link** and **grid link** (the PD's), **observed player** (whom the observer watches in the game), **PD access**, **station**, **check** (that it's the player), **practice** (with made-up players), **report** (on a match's cameras), **invite** (for an admin), **card**, **go live**, **replace** a link, **remove** a player, **revoke** access. Don't show WebRTC, STUN, SDP, token or feed to users.

## Brand Commitments
- Astryx, Meta's open source design system, neutral theme, chosen by the user. See DESIGN.md.
- Red means Live, or a destructive action about to happen. Colour is never the only cue.
- No eyebrow labels. Contrast is at least 4.5:1, with light and dark themes following the OS.
- The ISEC logo is ISEC's artwork, used here at Sean's request: in the page footer, and on invite cards, which fetch it from ISEC when they are drawn.
- Tally, a red panda with a gaming headset, helps players through setup and appears on invite cards. Also on the home page, which tells anyone without a link to use theirs. Not on admin pages, and never beside an error an admin has to act on.

## Evidence on Hand
None. Show no fake player names or stats beyond empty states.

## Product Principles
1. Match-day speed: the state of every player is readable at a glance from across the desk.
2. Links that act as passwords are copied, not left on screen.
3. Tell players what to do in plain words, never in codec jargon alone.
4. The page must load instantly on a weak venue network.

## Accessibility & Inclusion
WCAG 2.2 AA. Keyboard-operable, never colour alone, reduced motion respected.
