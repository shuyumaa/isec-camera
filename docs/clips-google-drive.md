# Clips on Google Drive

Researched December 2026. Nothing here is built into the camera server.

## Why the PD's computer has to record

Video goes from the player's browser to the PD's and never reaches the server, so the server has nothing to save. The clips have to be made where the picture arrives: in OBS or vMix. That is also the best copy, because it is what went on air.

## Recommended

1. **Record in OBS.** Turn on **Replay Buffer** (Settings, Output) and set a hotkey for **Save Replay**. One press saves the last 30 to 60 seconds. For a separate file per player, the free [Source Record](https://obsproject.com/forum/resources/source-record.1285/) plugin adds a recording filter to each source. Users report that its own replay buffer is unreliable, so rehearse it or use plain recording.
2. **Record to a folder of its own**, such as `ISEC clips`.
3. **Upload with one of these:**

| | Good for | Watch out |
|---|---|---|
| [Google Drive for desktop](https://support.google.com/drive/answer/13401938) | One PD, no commands. Add the folder under **Folders from your computer** | It syncs both ways: **deleting a clip on the computer also deletes it from Drive**. Shared drives can't be used this way |
| [rclone](https://rclone.org/drive/) | A shared drive for the whole crew. Copies one way and never deletes | A one-time setup in a terminal. Make your own client ID, because rclone's shared one stops working during 2026 |

With rclone, after `rclone config` has created a remote called `isec` on the shared drive:

```sh
rclone copy "ISEC clips" "isec:Clips" --min-age 2m
```

`--min-age 2m` leaves out a clip that is still being written. Run it after each match, or every few minutes from Task Scheduler. We haven't tested this command against your Drive.

## Before you choose

- **Mainland China.** Google is generally blocked there, so a PD in the mainland can't upload directly. Upload from Hong Kong or later from elsewhere, or use a service that works there.
- **A server-side upload wouldn't help.** Besides having no video, a Google service account has [no storage of its own](https://developers.google.com/workspace/drive/api/guides/quotas). It has to write to a shared drive, which needs Google Workspace.
- **Limits.** Google allows [750 GB of uploads per user per day](https://knowledge.workspace.google.com/admin/drive/storage-and-upload-limits-for-google-workspace). An hour of one camera is about 0.5 GB at 480p and 2.7 GB at 1080p.
- **Consent.** Many players are minors. Decide who can open the folder and when clips are deleted, and tell players.
