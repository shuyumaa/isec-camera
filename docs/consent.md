# Consent to the player check

Before the check takes a picture, the player's page asks for consent. The server keeps who agreed, to what, when, and the number of the wording they saw. It takes no pictures without it.

| Field | Meaning |
|---|---|
| `who` | `self`: the player, whom ISEC doesn't mark as under 14. `parent`: a player ISEC knows is under 14, who ticked that a parent or guardian agrees. `age`: ISEC doesn't know their age, and they ticked that they are 14 or older or that a parent agrees |
| `to` | `face`: face recognition, and an admin where it can't tell. `admin`: only a person looks |
| `wording` | The number of a section below, with `-zh` if the page showed it in Chinese |

To see them all, as a table for a spreadsheet:

```sh
docker compose exec -T control node dist/cli.js consents > consents.csv
```

It holds players' names, so keep it as safe as the rest. One line is one device, match and choice, with the time of the first yes. It stays after the player is removed, until the time an admin sets under **Settings**, **Privacy**. That is **Never** at first: decide how long you have to keep it.

**It records what was ticked, not that a parent really agreed.** Get parents' written consent too. This isn't legal advice.

**Changing the words:** change both languages, add a section here with the next number, and use it in `control/src/consent.ts` and `control/public/player-i18n.js`. Never change an old section. A test compares them.

## Wording 1
In use since December 2026.

- Automatic check: “Face recognition compares two pictures with your photo and checks that you’re really there. If it can’t tell, an admin looks. Pictures are deleted within two hours.”
- When an admin decides: “An admin compares two pictures with your photo. They’re deleted within two hours.”
- Tick box, under 14: “I’m under 14, and my parent or guardian agrees to this.”
- Tick box, age not known: “I’m 14 or older, or my parent or guardian agrees to this.”
- Buttons: “I agree, check me” and “Ask an admin instead”

### In Chinese (`1-zh`)
Shown after a press on **中文**. **Not yet checked by a native speaker or a lawyer.**

- Automatic check: “系统会用人脸识别技术，将现拍的两张照片与你的资料照片比对，并确认镜头前是你本人。无法判断时，由管理员查看。现拍的照片会在两小时内删除。”
- When an admin decides: “管理员会将现拍的两张照片与你的资料照片比对。现拍的照片会在两小时内删除。”
- Tick box, under 14: “我未满 14 周岁，我的父母或监护人同意以上内容。”
- Tick box, age not known: “我已满 14 周岁，或者我的父母或监护人同意以上内容。”
- Buttons: “我同意，开始验证” and “改由管理员验证”
