# ISEC Camera

Player cameras for ISEC broadcasts, in the browser. A player opens a personal link or scans a QR code, picks a camera and goes live. Nothing is installed.

Picture and sound go **straight from the player's browser to the PD's browser**, encrypted between the two. When their networks don't allow that, the server passes the encrypted packets on without being able to read them. It signs people in, hands out links and introduces the two browsers to each other.

```
player browser ═════════ video + mic, SRTP ═════════► PD browser or OBS
       │                                                 │
       └── HTTPS: "who wants to watch?" ──┐   ┌── HTTPS: "let me watch" + PD access token
                                          ▼   ▼
                              Caddy :443 ► control
                              coturn :3478, :443 (tells each side its public address,
                                    relays when that is better than the direct path)

isec.net.cn ◄──signed (HMAC)──► control: teams, matches, photos, lineups
```

- **Quality.** 480p at 30 fps by default, using about 1.2 Mbps, so the camera doesn't take the upload the game needs. A player can pick 360p (0.7 Mbps) or 720p (2.5 Mbps) instead. During big movement, or on a slow connection, the picture gets softer so that it stays smooth.
- **Microphone.** The page asks for it together with the camera. It is heard only while a player is live, with a mute button. Without a mic, or if they refuse it, the camera goes live alone. It adds up to 0.05 Mbps.
- **Recording.** The grid page records every camera, with sound, into a folder on the PD's computer, or only the seconds around aces and clutches. See [Recording](docs/recording.md).
- **VPNs are blocked.** A player with one on is told to turn it off, and their camera stops until they do. The page then goes on by itself.
- **Camera links.** Each player has their own link. Replace or remove it and the camera is gone within seconds.
- **Guided setup.** The first time, Tally the red panda walks the player through it: a check that it's really them, what they need, place the camera, ready. About two minutes.
- **Match end.** One minute after ISEC marks a match finished, its cameras stop on both sides.
- **PD access.** Each access covers one player, one station or everyone, can expire, and can be revoked.
- **ISEC.** Every team and match on isec.net.cn shows up under **Matches**. Put one on a station and its seats fill themselves. A seat's view link stays the same when the player changes. See [`integration/isec/`](integration/isec/README.md).

## What direct delivery means

Read this before relying on it for a show.

- **Some pairs need the relay.** Many mobile carriers, campuses and companies don't allow a direct connection. Those pictures go through the server on port 3478, over UDP, or over TCP where UDP is blocked. Browsers choose the direct path whenever there is one. A relayed picture is a little later, and each one uses its bitrate twice on the server, once in and once out: ten relayed 480p views need about 12 Mbps each way. **Rehearse with every player on the network they will use.**
- **The PD's browser picks the way for each camera.** It starts direct. If more than 3% of the packets go missing there, it tries the relay on this server, then the relay over TCP, and keeps the best. The new picture comes up before the old one goes, so there is no gap. If a connection breaks outright, it takes whichever way works within about four seconds. It remembers the choice for 12 hours.
- **The relay also works on port 443,** for networks that block 3478. nginx (`front`) shares that port between the website and the relay.
- **Each open view costs the player upload.** One full view uses about 1.2 Mbps at 480p and 2.5 Mbps at 720p. A small tile in a grid gets a small picture instead, up to 0.35 Mbps, and a full one when it grows. Recordings always get full ones, and so does anything in OBS taller than 270 lines. Every OBS source, grid and browser tab counts.
- **Limits.** A player can feed 5 views at once, or 3 from a phone. One PD access can open 4 of those per player, so it can take every place of a phone. The OBS scenes use two: the camera itself and **Observed player**. If someone takes them all on purpose, revoke their access.
- **IP addresses are visible unless you hide them.** On a direct connection, anyone with PD access to a player can find that player's IP address, and the player's device sees the viewer's. Someone who knows an address could try to flood it during a match. **Settings, Hide IP addresses** sends every picture through the relay instead, and the server takes both sides' addresses out of what the other is told. The video stays encrypted between the two browsers. Both sides need a working relay on 3478 or 443. Try it before match day.
- **Lost packets are sent again.** Video travels as small encrypted packets over UDP. No network delivers every one, so the viewer asks again for those that went missing. On a network that loses 2% or more, it also shows the picture a quarter of a second later, which hides most gaps. That ends after a good minute. When movement needs more data than the quality allows, the player's page shrinks the picture for a moment rather than let it stutter.
- **What the encryption covers.** Only the two browsers hold the keys, so nobody on the way can watch, including this server in normal running. The server does deliver the web pages and passes on the certificate fingerprints that the encryption relies on. Someone who took over the server could abuse that, so protect it.

This has been tested with Chromium on one machine, where the delay from camera to screen was about 0.04 s. Real networks add their own. Real OBS 32.2 on Linux kept every connection through scene switches. It has not been tested with Safari, Firefox, vMix, phones, OBS on Windows or a Mac, or across separate networks.

## Server

Without video, a small server is enough. In a [pressure test](#latency-and-pressure-tests) on a 4-core test machine, 72 live players and 3 PDs watching all of them used a third of one core and about 60 MB in the control server.

| | Needed |
|---|---|
| CPU | 1 core or more. `CONTROL_CPUS` in `.env` (default 1) must not exceed the core count |
| RAM | 2 GB. Sign-in is the heaviest work, at 128 MB each and up to five at a time. A face check needs about 270 MB while it runs, one at a time |
| Network | 30 Mbps or more, in case ten players need the relay at 480p with two views each. Direct pictures use none of it |
| Other | Public IPv4 address, Ubuntu 22.04 or 24.04, Docker CE 27 or newer |

## Deploy

Keep the live checkout where only root can change it. A checkout in a user's home directory is not safe for the automatic updater:

```sh
sudo git clone https://github.com/shuyumaa/isec-camera.git /opt/isec-camera
cd /opt/isec-camera
```

1. **DNS.** Point `cam.isec.net.cn` at the server with an A record. Add an AAAA record only if you also turn on IPv6 with `echo 'COMPOSE_FILE=docker-compose.yml:docker-compose.ipv6.yml' >> .env`. Otherwise all IPv6 visitors share one rate limit. On Docker older than 27, also set `"ip6tables": true` in `/etc/docker/daemon.json`.
2. **Firewall.** Run `sudo deploy/ufw.sh`. It opens 22 (rate-limited), 80, and 443 and 3478 (both UDP and TCP). If the hosting provider has a firewall too, open the same ports there. Browsers use UDP on both ports to discover their public address. If both fail, a relay over TCP or TLS can still work unless Direct only is on. Once the stack is running, check from another network:

   ```sh
   SITE=cam.isec.net.cn TRIES=1 node deploy/watch.mjs   # HTTPS, certificate, UDP 3478 and 443, TCP 3478
   ```
3. **Settings.** Run `sudo deploy/init.sh`. It asks for the domain and the Let's Encrypt email, then writes `.env` with random secrets.
4. **Certificate.** Let's Encrypt is automatic. To use your own, use `sudo` to put `fullchain.pem` and `privkey.pem` in `./certs/` and set `TLS_FILE=tls.own.caddy` in `.env`.
5. **Start.** Run `sudo docker compose up -d --build`.
6. **First admin.** Run `sudo docker compose exec control node dist/cli.js create-admin sean`. Type a password of at least 12 characters (it isn't shown), then add the printed secret to an authenticator app. Everyone else is invited from **Settings**, where admins also change their own password and make a link for one who lost their authenticator. If nobody can sign in, run the same command with `reset-admin`.
7. **Updates.** Install `acl` and `gpg` with `sudo apt install acl gpg`, then run `sudo deploy/install-updater.sh` once. From then on you update, restart and read logs in **Settings**.
8. Sign in at `https://cam.isec.net.cn/login`. The home page only tells players to use their link, and doesn't show where admins sign in. Send a match from the ISEC admin, or add players by hand.

### Updates

After `sudo deploy/install-updater.sh`, whatever is merged into `main` on GitHub installs itself within a few minutes, once the tests have passed there. GitHub then moves the branch `release` up to it, and the server follows that branch. It backs up first, and doesn't update by itself if that fails. It waits while a camera is live, or while a match on a station is within an hour. **Settings, Server** shows the version and what is waiting, and has **Update now**, **Restart** and **Show logs**. If a new version doesn't start, the previous one is put back and the failed one is skipped. Reload open pages after an update.

How it works: a root-owned systemd launcher checks the checkout, its parents, Git metadata, scripts, Compose files and build context before it runs `deploy/updater.sh` as root. It stops if a non-root account could change any of them. The web server can't reach Docker. It can only leave one word (`update`, `restart`, `logs`, `auto-on`, `auto-off`) in the separate `run/request/` directory. Whoever can push to this repository can therefore change what runs on the server: the tests stop mistakes, not someone who means harm. Use two-factor sign-in on GitHub.

An older installation under a user's home directory does not gain this protection from an ordinary update. Make a fresh root-owned clone in `/opt/isec-camera`, copy only `.env`, `.backup-key`, `backups/` and `certs/` from the old checkout, then run `sudo deploy/install-updater.sh` there. The named Docker volumes keep the database.

If the site itself doesn't open, use the server's terminal:

```sh
cd /opt/isec-camera && sudo docker compose logs --tail 50 front caddy control
sudo journalctl -u isec-camera-updater -n 50
```

To update by hand: `sudo deploy/backup.sh; sudo git pull --ff-only origin release && sudo docker compose up -d --build --remove-orphans && sudo docker compose up -d --force-recreate --no-deps caddy front`.

### Backups

With the updater installed, the server saves the database and `.env` into one encrypted file in `backups/`, once a day and before each update. **Settings, Server** says when the last one was made. It keeps them for two weeks, and at most five from before updates. To make one now, run `sudo deploy/backup.sh`.

**Two things are up to you,** because all of this is on the server's own disk:

1. Save the key in your password manager: `sudo cat .backup-key`. Without it nobody can open a backup, you included.
2. Copy the newest file to another computer now and then, and before a big match. Don't keep the key next to it.

To go back to a backup:

```sh
sudo deploy/backup.sh restore backups/daily-2026-12-26-030000.tar.gpg --yes
```

On a new server, set up [DNS and the firewall](#deploy), make the fresh root-owned clone in `/opt/isec-camera` as above and run the same command with your copy of the file. It asks for the key and brings back `.env` too, so skip `deploy/init.sh`. Then run `sudo deploy/install-updater.sh`. Your own certificate in `certs/` isn't in the backup.

Everything is then as it was at that moment. **Links and PD access that you replaced or revoked since work again,** so do that once more. The database from before the restore stays in the `control_data` volume as `isec-camera.db.before-restore`.

### Alerts

GitHub can look at the site from outside, twice an hour from 08:00 to midnight in China, and tell a chat when the page, the certificate or the relay breaks and when it works again. In the repository's **Settings, Secrets and variables, Actions**:

1. Add the variable `SITE`: `cam.isec.net.cn`.
2. Add the secret `ALERT_WEBHOOK`: the webhook address of a Discord channel, or of a Feishu, WeCom or DingTalk group robot.
3. Under **Actions, Watch**, choose **Run workflow** once to try it.

GitHub runs it late when it is busy, and it takes about 960 of a private repository's free minutes a month. Another computer can do it instead, but not the server itself: see the top of `deploy/watch.mjs`.

### Coming from a version with HLS


- `--remove-orphans` stops the old MediaMTX container.
- HLS links and playlists no longer work. Give the PD view links instead.
- Close port 8189 (TCP and UDP) in UFW and at the hosting provider. `deploy/ufw.sh` does not remove old rules, so run `sudo ufw delete allow 8189/tcp` and `sudo ufw delete allow 8189/udp`.
- `HOOK_SECRET`, `READ_PASS`, `PUBLIC_HOST` and `HLS_TMPFS` in `.env` are unused and can go. If `CONTROL_CPUS` is set, lower it to 1.
- Players, seats, links, admins and PD access are kept.

## Match day

When something goes wrong: [one page to print](docs/match-day.md).

**Seat the match.** Under **Matches**, press **Put on station** and choose one. Or do it from the ISEC admin: open the match, choose **Cameras** and send the lineup. After a substitution, **Update players** is behind the three dots. The [connection guide](integration/isec/README.md) covers the ISEC side.

**Add someone without a match.** **Add players** on the board shows everyone on ISEC, team by team. Tick as many as you like. **Not on ISEC** adds a name of your own.

**Send the invites.** **Save all cards**, behind the three dots of a match on the board, gives a ZIP with one picture per player: their name, match, QR code and link. **Camera link** on a player's row shows a single card to copy, share or save, and is where you replace the link or remove the player. The link on a card is personal, so send it only to that player.

**The day before.** Ask players to open their link on the network they will use and follow the setup. It ends with a test of camera, light, mic, upload and relay, for about ten seconds. The board then says **Tested**, or what to fix, and **Matches** counts who is ready. A test counts for two days.

**Answer checks.** Players waiting for you are at the top of the board, their picture beside the photo you have of them. See [Player check](#player-check).

**When the match ends.** ISEC marks it finished, and players see a one-minute countdown. **Keep cameras on** cancels it, **Stop cameras** skips it, and **Turn cameras back on** undoes it.

**Camera admin.** **Needs attention** lists players waiting for a check or refused, below 240p, below 20 fps, or live for 15 seconds without reporting a picture.

**Player.** Open the link, follow the setup and press **Go live**. 480p is chosen already. Pick 360p on a weak connection, and 720p only if the camera will be shown large and the upload is fast.

**PD.** On the board, open **PD access**, create one for a seat, a station or everyone, and send the PD its **PD link**. It lasts 12 hours unless you choose otherwise. Station and all-player access also cover players who join later. The link opens a page with the OBS setup, step by step, and every other link:

| Link | Gives |
|---|---|
| **All cameras** | Every camera in that access on one page, following the lineup |
| **Observed player** | Whoever the observer watches in CS2 |
| A team | Five cameras in one row, 1920 × 216. A sixth player takes the place of one whose camera is hidden |
| A player | One camera, full frame |

**Copy all** gives the players' links as names and links separated by tabs.

Anyone who has one of these links can watch, so treat it like a password.
Player and team links use their own access, limited by the server to those current cameras; editing a link cannot turn it into the parent PD view.

Team and view links show the picture and the player's name, and a green border while they speak. Nothing else, so they can go straight on air. Without a picture, the player's ISEC photo stands on ISEC blue instead, or the ISEC logo if they have no confirmed photo. A photo an admin added never goes on air.

**Muting and hiding.** On the board, the microphone and camera on a player's row turn their mic or picture off for every viewer, and on again. **Mute team** does it for a whole team. A mute stops the sound at the player's own browser and tells them. A hidden camera disappears from every view within a second, and the player stays live. Only admins can do this.

**OBS.** Send the PD their **PD link**. **Save OBS scenes** on that page gives a file with a scene for all cameras, the observed player, each team and each player, at 1920 × 1080. Switching scenes never reconnects a camera. The file holds the view links, so treat it like them, and save a new one when the players change.

**Observer file.** Camera downloads `gamestate_integration_isec_camera.cfg`. ISEC scoring uses `gamestate_integration_isec.cfg`. If the old file points to `/api/observer`, replace that camera configuration before restarting CS2. Keep the scoring file.

**Following the observer.** The scene **Observed player** shows whoever the observer watches in CS2, and nobody while they fly free. Tick **Between rounds, show who’s talking** before saving the scenes, and it cuts by itself while no round is on: first to whoever just had an ace or a clutch, then to whoever talks, and through all the cameras when it is quiet. No shot is shorter than three seconds. In OBS's **Studio Mode** you can watch it as a suggestion before you take it. What players say between rounds then goes on air, so tell them, or keep its fader down. The PD link gives a file for CS2 on the PC that spectates: put it in `Counter-Strike Global Offensive\game\csgo\cfg` and restart the game. CS2 then reports the watched player, the round, and all ten players' names, Steam IDs, health and kills to this server. The server uses the rounds only for [clips of aces and clutches](docs/recording.md#clips) and doesn't store them. A file from before December 2026 lacks the rounds: save it again. A player is found by the name they use in the game, also with a clan tag around it. The PD page asks about names it can't place, and remembers the answer for later matches. If the broadcast runs on a delay, delay this source in OBS by the same time. It has been tested with messages in Valve's format, not yet with the game itself.

To build scenes yourself, add a **Browser Source** with the view link, 1280 × 720, and leave both **Shutdown source when not visible** and **Refresh browser when scene becomes active** off: either makes the camera reconnect at each switch. In another scene, choose **Add Existing** instead of a new source, because every new source is another view that the player has to send. **Observed player** is transparent while nobody is watched.

If a camera stutters in OBS, open its view link in Chrome on the same computer. If it is smooth there, the cause is OBS:

- **Use custom frame rate** in the source's properties: off.
- **Settings, Advanced, Enable Browser Source Hardware Acceleration**: on. If it was on already, try it off. Restart OBS after changing it.
- **Settings, Video, Common FPS Values**: 60, or at least 30.
- **View, Docks, Stats**: missed or skipped frames mean that the computer is overloaded. Remove sources or lower the output size.

OBS's own bitrate setting doesn't touch what a Browser Source receives. It limits what OBS sends out, so if only the broadcast looks bad, raise it: about 6000 kbps for 1080p60, if your upload has room to spare.

**vMix.** Add a **Web Browser** input with the view link at 1920 × 1080.

Ten cameras in OBS take about 12 Mbps on the PD's connection at 480p, and as much of the server's for each PD who can't connect directly, and following the observer up to 5 more. A grid of 36 small tiles takes up to 13 Mbps, and one view from every player. Use station access for a smaller grid.

**Sound.** A **view link** plays the player's mic. In OBS, tick **Control audio via OBS** in the source's properties, so that it gets its own fader in the mixer. The **grid link** starts silent, with **Turn sound on** for each camera when you move the mouse. In OBS a grid stays silent, so use view links there. A browser tab may stay silent until you click in it. Rehearse with headsets: from a loudspeaker the players' voices would come back through their own mics.

**Recording.** Open the grid link in Chrome or Edge, move the mouse and press **Record** or **Clip reactions**. See [Recording](docs/recording.md).

**One upload per player.** Each source and page is another upload for the player, and a phone sends three at most. [The hub](hub/README.md), a prototype for the PD's computer, receives each camera once and shares it.

**VPN on** on the board means that a player's camera is off because of one. If they don't use a VPN, open **Camera link** on their row and press **Allow VPN**. **Settings, Players** has **Block VPNs** and shows what the server makes of your own connection, so you can try a VPN yourself. Clearing it turns the rule off for everyone.

**What the board says about a poor picture.** *Slow camera*: usually a dark room, so add light. *Slow upload* and *Unstable network*: move closer to the router or use a cable. *Slow device*: close other programs or choose a lower quality. The player's page says the same.

**Who did what.** **Settings, History** lists what admins did in the last 90 days, such as opening a camera link, approving a player or revoking access.

**If the server restarts** during a match, pictures that are already playing carry on for up to a minute without it. When it is back they blink once while the views are set up again. Nobody has to reload.

### Practice

**Matches, Practice** puts ten made-up players on a free station, so that PDs can rehearse with their own links and scenes, without a single player. Each has a name, a moving picture with the time on it, and a hum that counts as speech. Take one off the network, slow one down, or tick **Random trouble** and let it surprise the PD.

They are sent from the browser window where you started it, so keep that window in view: a hidden one slows down. Use a computer that isn't the PD's. Practice ends when you press **End practice** or close the page, when a match is put on that station, or after four hours. It needs PD access for that station or for everyone.

### Player check

Before a player goes live, the system makes sure that it's them, by comparing them with a photo, and that they're really there, not a photo or a video held up to the camera:

- **Players from ISEC**, in a lineup or added by hand, are compared with their ISEC photo. ISEC must have one, and if the team uploaded it, an ISEC admin has to confirm it on the player's page there. **Matches** lists who is missing.
- **Anyone else** isn't checked until you add a photo, when you add them or under **Camera link**. It must show one person, close up and looking straight ahead. A photo you add is also used instead of the ISEC one. A new photo ends an earlier pass, so the player has to be checked again.

Choose how in **Settings, Players**:

| | What happens |
|---|---|
| **Automatic** (default) | The server compares a front and a turned picture with the photo. After three misses an admin decides. An admin also decides if it may be a photo or a screen, there is no photo, the team uploaded the photo itself and no ISEC admin has checked it, the server is busy, or the player asks |
| **By hand** | You compare both pictures with the photo. No face recognition runs |
| **Off** | Anyone with the camera link can go live |

- **A real person.** The player is told to turn left or right, picked at random each time. A flat photo can't do that, and turning the wrong way costs a try, so a recording can't simply be repeated. A small model also looks for prints and screens in both pictures. What it doubts goes straight to an admin, who sees both pictures and which way the player should face.
- **One device.** A pass is for one browser, one match and up to 24 hours. After it, nobody can check in or go live with that link on another device. To let a player switch, press **Check again** in their Camera link window.
- **One network.** Going live or reloading on another network, such as mobile data instead of Wi-Fi, takes a new check on the same device. A camera that is already live stays on. Only a keyed mark of the network is stored, not the address.
- Players who aren't checked, because the check is off or they have no photo to compare with, aren't tied to a device.
- A poor picture (too dark, two people, too far away) doesn't cost a try.
- Players see their own ISEC photo and name at the top of their page.
- Photos from ISEC are fetched ahead of time, and an admin's browser keeps them until the photo changes or the admin signs out.
- A photo you add is stored encrypted, shown to admins only, and deleted when you remove it or the player. Backups from before then still hold it, for up to two weeks. An admin's browser keeps it for up to 12 hours. Ask the player before you add one.
- Pictures from the camera stay in memory only, and are deleted when an admin answers or after two hours. If one is lost before you answer, for example in a restart, the player's page takes a new one. No face data is stored. Nothing goes to another company.
- One check takes about 1 second of one core, or 0.15 seconds when the pictures can't be used, and runs beside the web server, one at a time. At most six wait; after that an admin decides. The engine uses about 270 MB while it runs. The engine stops after five idle minutes. Video never passes through the server, so a check can't slow a camera.
- **What it can't do.** It doesn't notice someone who sits down after the player has passed, or a video fed in through a program. When the camera's name is that of a known one, such as OBS Virtual Camera, the board and the check show it, but a name is easy to change. Someone skilled enough to copy the browser's stored key to another computer on the same network could get past the device rule.
- **How well it works.** In small trials, the same person scored 0.67 to 0.76 and different people at most 0.26, with the line at 0.363. All 10 real people in openly licensed clips passed, and none of 6 printed photos did: the turn stopped all six, while the model alone missed one. It hasn't been tried on phone or laptop screens. Hold one up yourself, and try your own players' photos, before you rely on it. The [models](control/models/README.md) are open source.
- **Rules.** Face recognition needs separate consent, which the page asks for, and must not be the only way, so **Ask an admin instead** is always offered. That takes the same two pictures, which only a person looks at. Players under 14 have to confirm that a parent or guardian agrees. The server keeps who agreed, to what and when, and takes no pictures without it: [the record and the wording](docs/consent.md). China's [2025 rules](https://www.twobirds.com/en/insights/2025/china/what-you-need-to-know-when-using-facial-recognition-technology-in-china) are strict about this, so get parents' written consent too. This isn't legal advice.

### VPNs

- **How one is noticed.** The server looks the player's address up in lists of VPN, hosting, Tor and relay networks, and compares the time in its country with the clock of the player's device. A country counts only when two sources agree on it. Mainland China, Hong Kong, Macau and Taiwan count as one region. It asks nobody else: the lists are a file in this repository, and addresses are neither stored nor sent anywhere.
- **Turning one off.** A browser keeps its open connection, which goes on through a VPN even after that is off. So the server closes the connection of anyone it stops, and offers no HTTP/3, whose connections can't be closed that way.
- **iCloud Private Relay counts as one,** because it hides the address in the same way.
- **What it misses.** A VPN that uses ordinary home connections in the player's own country, one that covers only the game, one in a country on the same clock whose addresses aren't on the lists, and one newer than the lists. **What it gets wrong:** a school or company that goes online through a data centre. Allow those players on the board.
- **The lists are made again every month,** as a pull request: [how](control/networks/README.md). Merge it when its numbers look right.

### Copying, screenshots and developer tools

On every page except the live view, which may be on air:

- Copying, dragging, saving, printing and the shortcuts for the page's source and the developer tools do nothing. Text can be selected only in fields and where an admin needs it.
- Open developer tools replace the page until they are closed. A camera that is live stays on under a cover: the board says **Developer tools open**, and it stays in the history.
- The keys that take screenshots on Windows and Mac blank the page.
- While another window is in front, a player's own picture is hidden, and so are faces and links on the admin pages. Cameras stay live.
- The files of the admin pages are sent only to a signed-in admin, and all files without comments or readable names.

**No website can prevent every screenshot or recording.** A phone's own screenshot, a program that is already recording and a second phone all still work. A browser must receive a page's files to show it, so someone skilled can read those of the pages they can open. The server therefore trusts nothing that a page says, and no secret is in those files.

### Phones

- **iPhone and iPad:** iOS 16.4 or newer, in Safari. The camera pauses if Safari goes to the background or the screen locks. Low Power Mode can lower the frame rate. Switching cameras freezes the picture for about half a second.
- **Android:** Chrome.
- Turn the phone sideways, put it on a tripod and plug it in.

### The report on a match

**Matches**, **Report** shows how each camera did: how long it was on air, how often and how long it was off, its frame rate and speed, and whether the picture came directly or through the server. Whoever had trouble is at the top, with what their page said was wrong and in how many earlier matches it was the same. It covers players on a station, and is deleted after 90 days.

## Security

- Video is encrypted with DTLS-SRTP between the two browsers. Offers and answers that ask for anything but one encrypted video stream and one mic are refused.
- Only ports 80, 443 and 3478 are published. On 443, nginx passes website connections to Caddy still encrypted. It opens only connections to the relay, and those from programs that don't say what they want, which it encrypts again for Caddy. The video inside stays encrypted either way. Docker's published ports bypass UFW, so nothing else is.
- Camera links and PD tokens are 256-bit random values. The database holds a hash for checking them and a copy sealed with `DATA_KEY` so that an admin can copy them again.
- Tokens travel in the part of the link after `#`, which browsers don't send to servers, and then in a header or request body. The page removes them from the address bar.
- Revoking PD access tells the player's browser to stop sending to it. Replacing or removing a player's link also makes every PD's page hang up, even if that player has altered their own page. A PD's page that can't reach the server drops all pictures after a minute, because it can no longer check who is allowed.
- An admin invite is a one-time link that works for 24 hours. The new admin chooses their own password. Inviting and removing admins takes a fresh 6-digit code, and removing one signs them out everywhere.
- Admins sign in with a password (scrypt) and a 6-digit code. Sessions use `__Host-` cookies, CSRF tokens and an exact Origin check. A browser that has signed in before has its own attempt limit for 90 days, so strangers' failed attempts can't lock it out. A new browser shares the limit of its network: if it says there were too many attempts, wait a minute or use another network.
- Rate limits count IPv4 per address and IPv6 per /64. Valid camera links and PD tokens have their own limits, so strangers can't use up a player's share. Each PD access can start 20 views a minute per player.
- The ISEC API, in both directions, uses HMAC-SHA256 with a timestamp and single-use nonces. It is off unless `ISEC_SECRET` is set.
- Containers are read-only and drop all capabilities, except that Caddy, nginx and coturn may bind low ports and nginx may give up its group. Control and coturn run without root.
- The relay (coturn) sends only between its own relay addresses, so it can't be used to reach this server's other services or anyone else. It needs a login that lasts at most five minutes, refreshed only while a player may go live or PD access remains active. Its key is its own, made from `DATA_KEY`, which it never sees. It keeps no logs.
- To use other STUN servers, set `STUN_URLS` in `.env` (`stun:host:port`, separated by commas). Whoever runs them sees the addresses of players and viewers.
- The player's page judges the light before it takes pictures, but the comparison itself happens on the server: a result from the player's own browser could be faked.
- Checks happen on the server. A browser that hasn't passed gets no viewers, whatever its page does.
- Pages and files are limited to 3,000 requests a minute per address. Caddy refuses AI crawlers and scanners that say who they are, closes slow connections, and never passes the paths scanners try to the app. Search engines are told to stay away. A flood larger than the server's own line has to be stopped by the hosting provider.
- Only a player's page may ask for the camera and the mic. Copying and developer tools: [above](#copying-screenshots-and-developer-tools).
- There are no access logs.
- Admins' authenticator secrets are stored encrypted with `DATA_KEY`. If you lose or change that key, nobody can sign in: run `reset-admin` as in [Deploy](#deploy), step 6.
- [Back up](#backups) the database and `.env`. Without them you have to send lineups and create access again.

## Latency and pressure tests

**Latency, on the real thing.** Go live on a player's device and point its camera at the PD's screen. On that screen open **Settings, Latency test**, choose the player and start. The page flashes a box 20 times and measures how long each flash takes to come back through the camera, the player's network, the PD's network and the screen. It needs PD access that covers the player. Do it on the networks you will use.

**Pressure.** `e2e/run.sh load 72 30` starts a throwaway copy of the stack on your own machine and drives it with 72 players and 3 PDs for 30 seconds, then prints response times and memory. Never point it at the real server. It doesn't test video. What limits video is each player's upload and the PD's download, so test that with real devices.

Last result, on a 4-core test machine with 72 players and 3 PDs watching everyone: no failed requests, 95% of view requests connected in 0.48 s, PD refreshes in 5 ms, and the control server never used more than 65% of one core.

## Development

```sh
(cd control && npm ci && npm run build && npm test)   # unit and integration tests
e2e/run.sh                                            # the whole stack on https://localhost, with a fake camera
node e2e/audio-stall.cjs                              # check recording and clip audio after a four-second stall
deploy/updater.test.sh                                # the updater, with real git and a stand-in for Docker
sudo deploy/updater-guard.test.sh                     # the updater's root-owned checkout boundary
deploy/backup.test.sh                                 # backup and restore, after the build above
node --test deploy/watch.test.mjs                     # the alerts
node design/mascot/draw.cjs                           # paints Tally again after a change to tally.js
```

Behind a proxy that intercepts TLS, run `EXTRA_CA=/path/ca.pem e2e/run.sh`. The CA is used only during the build.
