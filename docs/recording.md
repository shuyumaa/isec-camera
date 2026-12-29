# Recording

The grid page records every camera it shows, with sound, straight into a folder on the PD's computer. If that folder belongs to Google Drive, OneDrive, iCloud or Dropbox, their app uploads the files. The camera server isn't involved: it never has the video.

## Record

1. Open the **grid link** in **Chrome or Edge on a computer**. Safari and Firefox can't write to a folder.
2. Move the mouse and press **Record**.
3. Choose a folder and allow the page to change files in it.
4. Press **Stop recording** at the end, and wait for **Saved.** before you close the page.

The files go into a folder for the day:

```
ISEC 2026-12-26/
  M1-A1 Aust1N 19-05-09.mp4
  M1-A1 Aust1N 19-10-09.mp4
  Timeline 19-05-09.xml
```

- **A new file every five minutes** when recording alone. With clips on, the recording also splits at clip boundaries. Scheduled files overlap by about a second. A camera that reconnects or changes size starts a new file.
- **Format.** MP4 where the browser can make one, else WebM.
- **Space.** About 0.9 GB per camera and hour at 480p, 1.8 GB at 720p. When the disk is full the page says so and stops.
- **Keep the page open.** It keeps recording behind other windows. Closing it asks first.
- **Load.** Each camera is encoded again. In a test, ten at 480p took about one extra processor core, so record on another computer if the one with OBS is busy.

### Optional local recording check

After pressing **Record**, run this on the PD computer with Node 22.18 or newer. Use the actual day folder and station. The last two numbers mean five seats per side and a warning below 20 GiB free.

```sh
node deploy/recording-health.mjs --active "/Volumes/Video/ISEC 2026-12-26" M1 5 20
```

Keep the terminal visible and press **Ctrl+C** when recording stops. Every 30 seconds it checks free space and looks for a nonempty MP4 or WebM from each expected seat within the last six minutes. That allows one extra minute for each five-minute file to close. It reports changes locally without printing names or paths. Use it for continuous recordings with numbered seats. It cannot check picture or sound quality.

## Clips

**Clip reactions** saves every camera whenever somebody aces or wins a clutch (the last one standing against two or more), from at least 15 seconds before, if it was on by then, until 8 seconds after. **Clip now** does the same at any moment.

1. On the PC that spectates, save the file for CS2 from the PD link again, and restart the game.
2. Open the grid link, move the mouse, press **Clip reactions** and choose a folder.
3. It says **Waiting for CS2** until the first report from the game arrives.

```
ISEC 2026-12-26/
  19-05-25 Kestrel ace/
    M1-A1 Kestrel 19-05-00.mp4
    M1-B1 Moss 19-05-00.mp4
    Timeline.xml
```

- Moments that follow each other closely share one folder. A camera that reconnected or changed size has two files.
- The last minute of each camera waits in the browser's memory, about 15 MB each at 480p. It is written only when there is a clip.
- With **Record** and **Clip reactions** on, each camera is encoded once. The match recording uses shorter files, usually about 30 seconds. The timeline joins them in order.
- It has been tested with messages in Valve's format, not yet with the game itself. Keep **Clip now** at hand the first time.

## Edit

Each recording and each clip comes with a timeline, in the XML format of Final Cut Pro 7. It has every camera on a track of its own, placed at the moment its picture arrived at this computer, so all of them run together. A recording's timeline starts at the time of day and has a marker for each round, ace and clutch, if CS2 reports them.

- **DaVinci Resolve:** put the videos into the media pool, then **File, Import, Timeline**, and untick **Automatically import source clips into media pool**.
- **Premiere Pro:** **File, Import** the timeline. When it asks where the first video is, show it: it finds the others beside it.
- **Final Cut Pro** can't read this format without a converter.
- Keep the timeline in the folder with the videos. It is saved every minute, so after a crash only the end is missing.
- Another program has read these files correctly, but Resolve and Premiere themselves haven't been tried. Try one before a match day.

## Where to save

| | How | Watch out |
|---|---|---|
| **This computer** or an external drive | Choose any folder. The browser refuses a few, such as the whole Downloads or home folder: make one inside | Copy the files elsewhere afterwards |
| **Google Drive** | Install [Drive for desktop](https://support.google.com/drive/answer/13401938) and choose a folder in **My Drive** | It needs free space on the computer first |
| Google Drive, if the browser refuses that folder | Record to an ordinary folder, and add it in Drive for desktop under **Folders from your computer** | It syncs both ways: **deleting a file on the computer also deletes it from Drive** |
| **OneDrive, iCloud Drive, Dropbox** | Choose a folder inside theirs | It needs free space on the computer first |

Writing to a real Google Drive, OneDrive or iCloud folder hasn't been tested. Record for a minute and look for the file in Drive before a match day.

**Mainland China.** Google is generally blocked there, so Drive can't upload. Record to the computer and upload later, or use a service that works there.

**Why there is no "Connect Google Drive" button.** The page would need your own Google Cloud project and a sign-in for each PD, would lose footage whenever the connection drops, and wouldn't work in mainland China. A folder works offline, and with every drive that has an app.

## Record in OBS as well

OBS records what goes on air. Turn on **Replay Buffer** (Settings, Output) and set a hotkey for **Save Replay** to keep the last 30 to 60 seconds.

## Consent

Many players are minors. Their page says that the production team sees and hears them and may record it. Decide who can open the folder and when recordings are deleted, tell players, and get parents' consent where the law asks for it.
