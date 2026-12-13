# ISEC Camera design

Sean asked for **Meta's design style**. Meta doesn't publish a usable design system:
- **Meta's official web toolkit** ([Wearables web apps](https://wearables.developer.meta.com/docs/develop/webapps/design/getting-started/semantic-tokens/)) publishes token *names* only. It gives no colour, size or radius values, and it names **Noto Sans** as its only text face.
- **Meta's brand page** ([company brand](https://www.meta.com/brand/resources/meta/company-brand/)) gives no colours or fonts.

So this design adopts Meta's *visual language* as it appears on meta.com and in Meta's products, not an official token set. It is not Meta branding: no Meta logo, name or proprietary font (Optimistic) is used.

| Token | Value | Source |
|---|---|---|
| Font | Noto Sans 400/500/700, self-hosted latin woff2 (≈40 KB, OFL) | Meta Wearables web toolkit (official) |
| Accent | Meta blue `#0064E0`, hover `#0143B5` | meta.com; third-party token sets ([1](https://www.designmd.co/d/meta), [2](https://open-design.ai/plugins/design-system-meta/)) |
| Ink | `#1C2B33`; secondary `#465A69`; tertiary `#5D6C7B` | meta.com text colours |
| Page | `#F1F4F7` light, `#0D1418` dark; cards white or `#1C2B33` | meta.com surfaces |
| Live/negative | `#E41E3F` | Meta family products |
| Radius | 12 px fields, 16 px secondary surfaces, 24 px cards, pill buttons and tags | meta.com |

All tokens live in `control/public/style.css` (`@layer tokens`, `light-dark()`). Text is checked at ≥4.5:1 in both themes.

## Surface decisions

- **Admin = live board** (Operate): a grid of rounded white cards on a cool grey page, with a right rail for *Add player* and *PD access*.
  - The resolution readout is the loudest element on a card (2rem, 700). Frame rate, bitrate and uptime are soft grey tiles.
  - A live card gets a 2 px red ring and the **LIVE** pill. The word is always present, so colour is never the only cue.
  - Buttons are pills. Primary actions are filled Meta blue; secondary actions use a soft grey fill. *Remove* and *Revoke* use red text and arm on the first click, turning solid red before they act. There are no modals.
  - *Link & QR* shows the player's link and QR code in a soft panel.
- **Player page**: name and state pill, a rounded 16:9 stage, a Front/Back segmented control (a pill track with a raised white thumb), quality, a large *Go live* pill, then stat tiles. English and 简体中文.
- **Login**: one rounded panel, three filled fields.
- **Icons**: one authored SVG sprite (1.6 stroke, round caps and joins). No emoji.
- **Motion**: the LIVE dot pulses, the toast slides in, and presses scale buttons to 98%. Colour transitions run 120–240 ms. All of it is off under `prefers-reduced-motion`.
- **Logo**: the ISEC logo is protected artwork and is not used. The top bar shows a text wordmark, "ISEC Camera".
