# Consent to the player check

Before the check takes a picture, the player's page asks for consent. The server keeps who agreed, to what, when, and the number of the wording they saw. It takes no pictures without it.

| Field | Meaning |
|---|---|
| `who` | `self`: the player, whom ISEC doesn't mark as under 14. `parent`: a player ISEC knows is under 14, who ticked that a parent or guardian agrees. `age`: ISEC doesn't know their age, and they ticked that they are 14 or older or that a parent agrees |
| `to` | `face`: face recognition, and an admin where it can't tell. `admin`: only a person looks |
| `wording` | The number of a section below. |

To see them all, as a table for a spreadsheet:

```sh
docker compose exec -T control node dist/cli.js consents > consents.csv
```

It holds players' names, so keep it as safe as the rest. One line is one device, match and choice, with the time of the first yes. It stays after the player is removed, until the time an admin sets under **Settings**, **Privacy**. That is **Never** at first: decide how long you have to keep it.

**It records what was ticked, not that a parent really agreed.** Get parents' written consent too. This isn't legal advice.

**Changing the words:** add a section here with the next number, and use it in `control/src/consent.ts` and `control/public/player-i18n.js`. Never change an old section. A test compares them.

## Wording 1
In use since December 2026.

- Automatic check: “Face recognition compares two pictures with your photo and checks that you’re really there. If it can’t tell, an admin looks. Pictures are deleted within two hours.”
- When an admin decides: “An admin compares two pictures with your photo. They’re deleted within two hours.”
- Tick box, under 14: “I’m under 14, and my parent or guardian agrees to this.”
- Tick box, age not known: “I’m 14 or older, or my parent or guardian agrees to this.”
- Buttons: “I agree, check me” and “Ask an admin instead”
