// Optional local PD check. Read only the selected day's folder metadata. Never print filenames or paths.
import { lstat, opendir, statfs } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

const ROTATION = 5 * 60_000, GRACE = 60_000;
const file = /^(M[1-9])-([AB])([1-6]) .+ \d{2}-\d{2}-\d{2}(?: \(\d+\))?\.(?:mp4|webm)$/;

export async function checkRecording({ folder, station, perSide, minGiB, start }, now = Date.now()) {
  const { bavail, bsize } = await statfs(folder);
  const lowDisk = bavail * bsize < minGiB * 2 ** 30;
  const waiting = now - start < ROTATION + GRACE;
  const recent = new Set();
  for await (const entry of await opendir(folder)) {
    if (!entry.isFile()) continue;
    const match = file.exec(entry.name);
    if (!match || match[1] !== station || Number(match[3]) > perSide) continue;
    const seat = match[2] + match[3];
    if (recent.has(seat)) continue;
    const info = await lstat(join(folder, entry.name));
    // File System Access publishes the data on close. An open file is an empty placeholder.
    if (info.isFile() && info.size && info.mtimeMs >= start && info.mtimeMs <= now && now - info.mtimeMs <= ROTATION + GRACE) recent.add(seat);
  }
  return { lowDisk, waiting, missing: waiting ? 0 : 2 * perSide - recent.size };
}

async function main([active, folder, station, count = '5', reserve = '20', ...extra]) {
  const perSide = Number(count), minGiB = Number(reserve);
  if (active !== '--active' || !folder || !/^M[1-9]$/.test(station) || !/^[1-6]$/.test(count) || !Number.isFinite(minGiB) || minGiB <= 0 || extra.length) {
    console.error('Usage: node deploy/recording-health.mjs --active DAY_FOLDER M1 [cameras-per-side] [minimum-free-GiB]');
    return 2;
  }
  const start = Date.now();
  let last;
  for (;;) {
    let state;
    try { state = await checkRecording({ folder, station, perSide, minGiB, start }); }
    catch { console.error('Recording folder unavailable. Check the drive and restart this check.'); return 2; }
    const status = [
      state.lowDisk ? `Low disk space. Less than ${minGiB} GiB available.` : '',
      state.waiting ? 'Waiting for the first recording files.' : state.missing ? `Missing recent recordings for ${state.missing} of ${2 * perSide} cameras.` : 'All cameras have recent recording files.',
    ].filter(Boolean).join(' ');
    if (status !== last) {
      if (state.lowDisk || state.missing) console.error(status); else console.log(status);
      last = status;
    }
    await wait(30_000);
  }
}

if (process.argv[1] === import.meta.filename) process.exitCode = await main(process.argv.slice(2));
