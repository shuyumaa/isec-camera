# ISEC Camera design

The look is **[Astryx](https://github.com/facebook/astryx)**, Meta's open source design system (MIT, public beta), with its **neutral** theme.

Astryx ships as React components with StyleX. These pages have no React, a strict CSP and a size budget (PRODUCT.md), so we don't load the package. `control/public/style.css`, with `admin.css` and `player.css` for their own pages, takes the neutral theme's token values and rebuilds the few components we need to the same specs, in plain CSS. It is Astryx's design, not its code. To update, compare against `@astryxdesign/theme-neutral` and `@astryxdesign/core`.

## Tokens

All in `@layer tokens`, once for light and once for dark in a `prefers-color-scheme` query (not `light-dark()`, which iOS 16.4 lacks).

| | Light | Dark |
|---|---|---|
| Page, surface | `#f1f1f1`, `#fff` | `#1b1b1b`, `#262626` |
| Text, secondary | `#000`, `#474747` | `#fff`, `#9e9e9e` |
| Accent (primary button, focus) | `#1b1b1b` | `#f1f1f1` |
| Error (Live, armed) | `#c9303a` | `#ff705d` |
| Warning badge | `#fae19e` with `#4b3900` | `#e2b623` at 24% with `#eec448` |
| Done badge | `#c4ecd0` with `#0a4a20` | `#4cc97a` at 24% with `#8fe3ad` |
| Border, control border | black at 8%, `#d4d4d4` | white at 10%, `#525252` |

- **Type:** Figtree 400, 500 and 600, self-hosted (34 KB, OFL). Body 14 px, supporting 12, section 17, page title 24. A player's Chinese name uses the system font.
- **Space:** a 4 px scale. 48 px between sections, 24 px inside one, 16 px from a heading to what it heads, 8 px or less within a thing. **Radius:** 10 px controls, 12 px cards and dialogs, full for badges.
- **Height:** controls are 32 px, and 44 px on touch screens.

Our own changes to Astryx: the larger touch size, and a lighter selected segment (`#474747`) in dark so that it stands out.

## Components

- **Button:** primary, secondary, ghost, destructive. At most one primary on a page, and one action to see in a row. A destructive button asks first: one press turns it solid red with a question ("Remove and disconnect?"), a second one acts. In a dialog, buttons share rows of two, and the destructive one has the last row to itself, so its question always fits.
- **Menu:** three dots for what is needed less often. Never for a single thing that is needed often.
- **Badge:** Live is solid red. A problem is yellow. Tested is green. Offline is plain grey text, because it's nothing to look at. The word is always there.
- **Banner:** grey for information, yellow for a warning, light red for an error.
- **Segmented control:** board filters, and front or back camera.
- **Also:** field, select, dialog, toast, table in a card.

## Pages

- **Players (the board):** checks that wait for an admin come first. Then a section for each match, headed by its teams, state and station, with a card of its players, team by team. Players on no station come last. A row says who, how it goes, the picture, and has the mic, the camera and one action. An icon that is pressed means off. Below 62 rem each row becomes a small block.
- **Matches:** a row says what is missing, in yellow, and has the next step: **Put on station**, or a menu once it's on one, or **Report**.
- **Settings:** its parts on the left, one at a time on the right. On a phone they are above.
- **PD access:** each access with its link, and the form only when a new one is asked for.
- **Player:** their face and name at the right of the top bar, where an admin's name is. Then status, 16:9 preview, then quality and one large button. On a wide screen the controls sit beside the preview.
- **VPN:** a step of its own with Tally, no button. It names the country they connect from and goes on by itself.
- **Face check:** only the circle that is compared shows, mirrored. A ring of marks fills in green while the player holds still, and on the side to turn to, with arrows. A green tick means a picture was taken, a larger one that the player passed. When it's dark the whole page turns white and lights the face. Green is for done, and on air for speaking.
- **Checks for an admin:** three squares side by side, the photo on file, now, and turned. The last is captioned with the way they should face, because that is what an admin compares it with.
- **Setup test:** runs by itself on the last step, in Tally's title. A pass changes nothing on the page; only what needs fixing is said.
- **PD page:** numbered steps with one primary button, then what comes up during a match, then the links. No panels.
- **Live view:** the grid is black, with names and controls. A view or team link goes on air as it is: 16:9, the name on black in the bottom left corner, a green border while they speak, no other text. Without a picture, their ISEC cut-out stands on the bottom edge on flat ISEC blue (#0043ce), or the white logo sits in the middle, and the name stays where it was. It changes at once, without motion. **Record**, **Clip reactions** and the sound buttons show while the mouse moves, and never in OBS. Only a problem with a recording stays on screen.
- **Sign-in:** a heading, three fields, a button. No panel. A 6-digit code is six boxes drawn over one real field, so pasting, password managers and screen readers work. The last digit signs in. Codes that create or remove something wait for the button.
- **Add players:** a large dialog. Teams in alphabetical order, each with its school, then one tile per player: photo, name, and a tick when chosen. Each face is centred in its circle, measured like "Recent transfers" on ISEC. Without a photo the circle shows the name's first letter. The whole tile is the checkbox. Players already on the board are dimmed.

## Rules

- What needs someone stands out: yellow, or the one primary button. What only informs is grey text. Nothing else has colour.
- Red is for Live and for an armed destructive button. Light red marks destructive buttons and errors.
- No eyebrows, tracked capitals, gradients, glows, coloured side bars or cards inside cards.
- Text contrast is at least 4.5:1 in both themes.
- Icons come from one sprite (1.5 stroke, round ends). No emoji or text symbols as icons.
- Motion only answers an action: dialog, toast, hover. It is off with `prefers-reduced-motion`.
- Say it once, and only if someone needs it to act. No intro that repeats a heading, no text explaining a control that is clear by its label.
- Sentence case. Say what happened and what to do next. The words to use are in PRODUCT.md.
- Every page ends with the ISEC logo, "© 2026 International School Esports Committee. All rights reserved." (the current year) and, on the right, a link to ISEC. The camera page has no link, so nobody leaves it by accident. The live view has no footer, because it goes on air.
- The middle of the logo's letters sits on the middle of the text. The plus sign rises above them.
- The ISEC logo appears only in the footer, in the text colour, on invite cards, and on air for a player without a photo. The header shows Tally's face and "ISEC Camera".

## Tally

A red panda in a gaming headset, painted by `design/mascot/tally.js` on a canvas and exported as WebP: warm rust fur, cream mask, dark legs, green headset lights. Eight poses, one meaning each: wave (welcome), camera (allow it), place (put it here), check (looking closely), cheer (ready), wait (an admin is looking), oops (try again), sleep (match over). The colour in setup is Tally's; the controls around stay neutral. Shown at 240 px alone and smaller beside the camera picture, so the button stays on screen.

Twenty more poses and a desk scene are for guides and other print, in `design/mascot/guide/`: scanning the card, turning the head, a phone hotspot and so on. The site doesn't load them. No sparkles in new poses.

Text can't be selected or copied, except in fields and where an admin needs it. Pictures can't be dragged, long-pressed or saved from a menu, and Tally's and the logo's files open only inside these pages. The rest is in the README.

The face alone is the site's icon: `tally-icon.png` in the browser tab and at 28 px in the header, `tally-icon-phone.png` on ISEC's blue for a phone's home screen.

## Invite card

1080 × 1440 PNG, drawn in the browser by `card.js`. A match poster in ISEC's blue (`#0043ce`, foot `#001d6c`), all text white:

- The player's name is the headline and takes the width it can get. Teams and time below it.
- Left: "Scan to set up your camera" and the QR code, 400 px so it scans from another screen.
- Right: one Tally, waving, centred in the right half and standing on the foot. Nothing overlaps Tally or the code. No player photo.
- Foot: "Only for you" and the link.
