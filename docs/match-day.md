# When something goes wrong on match day

Print this page and keep it next to the PD. Work from the top of each list and stop once it helps.

**Write in before the match:** Admin on duty ____________________ Server terminal ____________________ PD's backup computer ____________________

**First:** cut to the game. Viewers forgive a missing camera, not a broken one.

## One camera

| You see | Do this |
|---|---|
| Their photo or the ISEC logo on air, **Offline** on the board | Ask the player to open their camera link again and press **Go live**. |
| **Can’t connect to this player’s network** | Ask them to switch to a phone hotspot or another Wi-Fi, then go live again. |
| The picture stutters or is blurred | Read what the board says next to the player, and tell them. Then have them choose 360p. |
| Fine in Chrome, stutters in OBS | **Settings, Advanced**: turn browser source hardware acceleration the other way and restart OBS. |
| **VPN on** | Ask them to turn it off. If they have none: **Camera link**, **Allow VPN**. |
| The player check won't pass | Compare the pictures at the top of the board and decide yourself. |
| Wrong person, or something that must not be on air | The camera button on the player's row hides them everywhere within a second. The microphone button mutes them. |
| The link leaked, or doesn't work any more | **Camera link**, **Replace link**, and send the new card. |

## Every camera

| You see | Do this |
|---|---|
| Black in OBS, fine in Chrome | Right-click the source, **Refresh**. Then restart OBS. |
| The PD link says it has ended | An admin opens **PD access**, makes a new one, and the PD saves the OBS scenes again. |
| Cameras stopped after the match was marked finished | **Turn cameras back on**, beside the match on the board. |
| The site doesn't open, cameras still play | Leave every page and OBS open. Pictures last about a minute without the server. Go to **The server**. |
| The site opens for some people only | Try mobile data. If that works, it's that network, not the server. |

## The server

1. **Settings, Server, Restart**. Pictures blink once. Players reload nothing.
2. The site doesn't open? On the server:

   ```sh
   cd ~/isec-camera && sudo docker compose ps
   sudo docker compose logs --tail 50 front caddy control
   sudo docker compose restart
   ```
3. Still down? Restart the machine at the hosting provider. Everything starts again by itself.
4. Broken since an update? Clear **Update automatically** in **Settings, Server**, then revert the change on GitHub.
5. Not back within ten minutes? Play the match without cameras. [Restoring a backup](../README.md#backups) is for afterwards.

## The day before

- Every player says **Tested** on the board.
- [Practise](../README.md#practice) with the PD: drop a camera, and cut away from it.
- **Settings, Server** shows a backup from today. Copy it off the server.
- Nobody merges anything on GitHub until the match is over.
