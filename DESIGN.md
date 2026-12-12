# ISEC Camera design

This product inherits the **ISEC design system** (`shuyumaa/isec` → `DESIGN.md`): Carbon structure, IBM Plex Sans, square corners, slate cards on a darker page, 1px dividers and 2px heading rules, and game-semantic colour checked at ≥4.5:1 in both themes. Tokens are ported in `control/public/style.css` (`@layer tokens`, using `light-dark()`).

## Surface decisions

- **Admin = live board** (Operate): a grid of player cards with a right rail for *Add player* and *PD access*. Each card is readable from across the desk.
  - The resolution readout is the loudest element on a card (2rem, 600). Frame rate, bitrate and uptime sit in a ruled label/value row.
  - A live card's heading rule turns **red** and carries the **LIVE** tag. The word is always present, so colour is never the only cue.
  - Only live players get a solid blue *Copy HLS URL*. On offline cards it is ghost, so blue stays a strong signal.
  - Destructive actions (*New link*, *Remove*, *Revoke*) arm on the first click and act on the second. There are no modals.
  - Secrets (camera links) appear once, in a bordered copy box. PD URLs are fetched on demand.
- **Player page** (Operate, phone or laptop):
  - Layout: name and state tag, then a 16:9 black stage, the camera picker beside a large *Go live*/*Stop* button, and the actual-sent stats.
  - Messages explain quality limits in plain words.
- **Login**: one panel, three fields.
- **Fonts**: Plex Sans 400/600 latin woff2, self-hosted and preloaded (≈47 KB, cached). Chinese names fall back to PingFang SC or Microsoft YaHei.
- **Icons**: one authored SVG sprite (1.5 stroke, square caps). No emoji or glyph icons.
- **Motion**: the LIVE dot pulses, the toast slides in, and there are 110–240 ms colour transitions. All of it is disabled under `prefers-reduced-motion`.
- **Logo**: the ISEC logo is protected artwork and is not used. The top bar shows a text wordmark, "ISEC Camera".
