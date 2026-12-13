# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users
- **Players** in an ISEC CS2 match. They open a personal link on a laptop or a phone (equally likely) and send their face-cam to the broadcast. The player page is a one-time setup under match-day pressure, sometimes on a phone on a tripod beside the gaming PC.
- **Admins: Sean plus PD/staff** (several accounts, all equal). On match day they watch who is live and at what quality, and send links. They copy each player's HLS URL into OBS/vMix, rotate or revoke a link, and issue PD access.

## Product Purpose
Get every player's camera into the broadcast at the best quality their device allows (up to 4K) with no app install. Each player becomes an encrypted HLS feed the PD can pull. Success is that every player is live at a usable resolution before the match, and that nobody outside the production can watch or inject a feed.

## Positioning
Self-hosted on ISEC's own server: per-player revocable links, encrypted HLS with keys behind auth, no third-party relay.

## Operating Context
Match-day production: OBS/vMix on the PD machine, players spread across homes or venues on varied networks, Discord for comms. The admin page sits open on a second screen during the show.

## Capabilities and Constraints
- Server-rendered HTML with vanilla JS, a strict CSP (no inline scripts or styles, no external hosts), and under 50 KB per page.
- Player page: camera picker, preview, Go live/Stop, and the resolution, fps, bitrate and codec actually sent, plus the reason quality is limited.
- Admin: players (live state, quality, copy link shown once, rotate, remove), PD access tokens (per player or all, with optional expiry), and sign-in with password plus TOTP.
- Video only, no audio. Terms: "player", "PD access", "camera link".

## Brand Commitments
Follow ISEC's design system (`shuyumaa/isec` DESIGN.md), as confirmed by the user:
- Meta-style visual language (see DESIGN.md): Noto Sans, Meta blue #0064E0 on ink #1C2B33, pill buttons, rounded flat cards on a cool grey page.
- Colour means something: red is reserved for LIVE, green for success, red-70 for errors, and blue for interaction. Colour is never the only cue.
- No eyebrow labels. Contrast is at least 4.5:1, with light and dark themes following the OS.
- The ISEC logo is protected artwork and is not copied here. Use a text wordmark.

## Evidence on Hand
None. Show no fake player names or stats beyond empty states.

## Product Principles
1. Match-day speed: the state of every player is readable at a glance from across the desk.
2. Secrets are shown once and copied, never displayed persistently.
3. Tell players what to do in plain words, never in codec jargon alone.
4. Fast and dependency-free: the page must load instantly on a weak venue network.

## Accessibility & Inclusion
WCAG 2.2 AA. Keyboard-operable, never colour alone, reduced motion respected.
