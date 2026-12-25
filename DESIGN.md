# ISEC Camera design

Sean asked for **Meta's design style**. Meta doesn't publish a usable design system:
- **Meta's official web toolkit** ([Wearables web apps](https://wearables.developer.meta.com/docs/develop/webapps/design/getting-started/semantic-tokens/)) publishes token *names* only. It gives no colour, size or radius values, and it names **Noto Sans** as its only text face.
- **Meta's brand page** ([company brand](https://www.meta.com/brand/resources/meta/company-brand/)) gives no colours or fonts.

So this design adopts Meta's *visual language* as it appears on meta.com and in Meta's products, not an official token set. It is not Meta branding: no Meta logo, name or proprietary font (Optimistic) is used.

| Token | Value | Source |
|---|---|---|
| Font | Noto Sans 400/500/700, self-hosted latin woff2 (≈40 KB, OFL). Sizes: 14 / 16 / 18 px, page title 28 px | Meta Wearables web toolkit (official) |
| Action | Meta blue `#0064E0`, hover `#0143B5`. The only accent colour; used for primary buttons and links | meta.com |
| Live | `#D31839`. Used only for the Live status and an armed Remove, Revoke or Delivery save | Meta family products |
| Text | `#1C2B33`, secondary `#5D6C7B` (dark: `#F1F4F7`, `#A3B1BC`) | meta.com text colours |
| Surfaces | page white / `#0D1418`; one tint `#F1F4F7` / `#1C2B33`; hairlines `#DEE3E9` / `#2C3E49` | meta.com |
| Radius | 12 px fields, 16 px cards and the link box, pill buttons and status | meta.com |

All tokens live in `control/public/style.css` (`@layer tokens`, `light-dark()`); the page follows the system light or dark setting. Text is checked at ≥4.5:1 in both themes. Error (`#C1112F`) and warning (`#8A5A00`) colours appear only on text, always with words.

## Rules (cleanup pass, Dec 2026)

- No decoration: no gradients, glows, pulsing dots, coloured rings, tinted tag variants, press-scale effects or tiles nested inside cards.
- Hierarchy comes from type and space. Each page has one `h1`, and every section or card under it is an `h2`. Lines and spacing separate content; a card is used only for a repeated item (one player).
- One primary button per context (blue fill). Everything else is an outlined pill.

## Surface decisions

- **Admin = live board** (Operate): a grid of bordered player cards, and a side column for *Add player* and *PD access*. The side column is plain sections divided by a hairline, not boxes.
  - The resolution readout is the loudest element on a live card. Frame rate, bitrate and uptime are a plain label/value row.
  - A live card shows the red **Live** status. The word is always present, so colour is never the only cue. When live, *Copy HLS URL* becomes the card's primary (blue) button.
  - *Remove* and *Revoke* use red text and arm on the first click, turning solid red before they act.
  - *Delivery* (button in the board head, showing the current choice) opens a dialog with three radio options, each with a sentence on what it costs, and a note on IP addresses. With cameras live, *Save delivery* arms in the same red and asks "Switch N live cameras?" before it acts.
  - The *Link type* select (*Live view*, the default, or *HLS*) decides what the copy buttons give. In Direct only, HLS choices are disabled.
  - *Link & QR* shows the player's link and QR code in the one tinted box.
- **Player page**: name, then status and language; a rounded 16:9 stage; a Front/Back segmented control (the selected side is filled with the text colour); quality; a large *Go live* button; then a plain stats row under a hairline. English and 简体中文.
- **Login**: a heading, three outlined fields and one button. No panel.
- **Icons**: one authored SVG sprite (1.6 stroke, round caps and joins). No emoji.
- **Motion**: only the toast fades in, plus 120 ms colour changes on hover. Both are off under `prefers-reduced-motion`.
- **Logo**: the ISEC logo is protected artwork and is not used. The top bar shows a text wordmark, "ISEC Camera".
