# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users
- **Players** in an ISEC CS2 match. They open a personal link on a laptop or a phone (equally likely) and send their face-cam to the broadcast. They set it up once, under match-day pressure, sometimes on a phone on a tripod beside the gaming PC.
- **Admins: Sean plus PD/staff** (several accounts, all equal). On match day they watch who is live and at what quality, send camera links, and copy view links into OBS or vMix.

## Product Purpose
Get every player's camera into the broadcast at the best quality their device allows (up to 4K) with no app install. Success is that every player is live at a usable resolution before the match, and that nobody outside the production can watch or go live as a player.

## Positioning
Video goes straight from the player's browser to the PD's, encrypted between the two. ISEC's own server introduces them and never receives video.

## Operating Context
Match-day production: OBS/vMix on the PD machine, players spread across homes or venues on varied networks, Discord for comms. The admin page sits open on a second screen during the show.

## Capabilities and Constraints
- Server-rendered HTML with vanilla JS, a strict CSP (no inline scripts or styles, no external hosts), and under 50 KiB of HTML, CSS and JS per page (fonts excluded).
- Direct delivery only. No relay, no server video, no choice of delivery.
- Player page: camera picker, preview, Go live/Stop, the resolution, frame rate, bitrate and codec actually sent, and plain advice when something limits them.
- Admin: players (status, picture, camera link, replace, remove), PD access (per player, station or all, with optional expiry), and sign-in with a password plus a 6-digit code.
- Video only, no audio.

## Words
Use the same word everywhere: **player**, **camera link** (the player's), **view link** and **grid link** (the PD's), **PD access**, **go live**, **replace** a link, **remove** a player, **revoke** access. Don't show WebRTC, STUN, SDP, token or feed to users.

## Brand Commitments
- Astryx, Meta's open source design system, neutral theme, chosen by the user. See DESIGN.md.
- Red means Live, or a destructive action about to happen. Colour is never the only cue.
- No eyebrow labels. Contrast is at least 4.5:1, with light and dark themes following the OS.
- The ISEC logo is protected artwork and is not copied here. Use a text wordmark.

## Evidence on Hand
None. Show no fake player names or stats beyond empty states.

## Product Principles
1. Match-day speed: the state of every player is readable at a glance from across the desk.
2. Links that act as passwords are copied, not left on screen.
3. Tell players what to do in plain words, never in codec jargon alone.
4. The page must load instantly on a weak venue network.

## Accessibility & Inclusion
WCAG 2.2 AA. Keyboard-operable, never colour alone, reduced motion respected.
