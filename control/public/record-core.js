// Records cameras into a folder on this computer. No DOM: unit-tested in Node.
const TYPES = ['video/mp4;codecs=avc1.64001F,mp4a.40.2', 'video/mp4;codecs=avc1.64001F,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];
const SEGMENT_MS = 5 * 60_000, OVERLAP_MS = 1000, CHUNK_MS = 2000, MAX_WAITING = 256 * 2 ** 20;
const DRAIN_MS = 5000, IO_TIMEOUT_MS = 30_000;
const stalled = Symbol('folder stalled');

// A disconnected drive can leave just one pending operation, far below the
// queued-byte limit. Stop must still let the other cameras finish.
export async function folderIO(operation, onLate = undefined, limit = IO_TIMEOUT_MS) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      if (onLate) operation.then(onLate).catch(() => {});
      reject(stalled);
    }, limit);
  });
  try { return await Promise.race([operation, timeout]); }
  finally { clearTimeout(timer); }
}

/** The formats this browser can record, best first. MP4 opens in every editor. */
export const pickTypes = (can = t => MediaRecorder.isTypeSupported(t)) => TYPES.filter(can);

const two = n => String(n).padStart(2, '0');
export const dayFolder = d => `ISEC ${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
export const time = d => `${two(d.getHours())}-${two(d.getMinutes())}-${two(d.getSeconds())}`;
/** A name without what Windows, macOS or a synced drive refuse. */
export const safe = name => name.normalize('NFC').replace(/[\\/:*?"<>|~#%\u0000-\u001f\u007f]+/g, ' ').replace(/^[\s.]+|[\s.]+$/g, '').replace(/\s+/g, ' ').slice(0, 60).trim();
/** Who and when. */
export const fileName = (name, d, type) => `${safe(name) || 'Camera'} ${time(d)}.${type.startsWith('video/mp4') ? 'mp4' : 'webm'}`;
export const problemOf = e => e === stalled ? 'slow' : e?.name === 'QuotaExceededError' ? 'full' : 'blocked';

// Keep cleanup running if the drive returns after the timeout.
export function testFolder(folder) {
  return folderIO(probeFolder(folder)).catch(problemOf);
}

async function probeFolder(folder) {
  const name = `ISEC ${crypto.randomUUID()}.tmp`;
  let created = false;
  try {
    const exists = await folder.getFileHandle(name).then(() => true, e => { if (e.name === 'NotFoundError') return false; throw e; });
    if (exists) return 'blocked';
    const handle = await folder.getFileHandle(name, { create: true });
    created = true;
    const file = await handle.createWritable();
    await file.write(new Blob(['ISEC'])); await file.close();
    return '';
  } catch (e) { return problemOf(e); } finally { if (created) await folder.removeEntry?.(name).catch(() => {}); }
}

/**
 * One file per camera, and a new one every few minutes: a file is only complete once it is closed, so a crash costs the last one.
 * `onProblem` gets 'full', 'blocked', 'slow' or 'format' once, when recording has stopped by itself.
 */
export function createRecording({ folder, types, onProblem, Recorder = globalThis.MediaRecorder, now = () => new Date(), segmentMs = SEGMENT_MS, maxWaiting = MAX_WAITING }) {
  const cameras = new Map(), files = new Set(), names = new Set();   // cameras: id → { name, media, height, take, timer }
  const made = [];   // { camera, file, from, to }, `to` once it has ended
  let over = false, held = false, waiting = 0, format = 0;

  let failure = '';
  function fail(why) { failure ||= why; if (!over) { halt(); onProblem(why); } }

  /** Reserves a name nobody uses, here or in the folder. */
  async function newFile(name, at, type) {
    const full = fileName(name, at, type), dot = full.lastIndexOf('.');
    for (let n = 1; ; n++) {
      const file = n === 1 ? full : `${full.slice(0, dot)} (${n})${full.slice(dot)}`;
      if (names.has(file)) continue;
      names.add(file);
      if (await folder.getFileHandle(file).then(() => true, e => { if (e?.name === 'NotFoundError') return false; throw e; })) continue;
      return { file, out: await (await folder.getFileHandle(file, { create: true })).createWritable() };
    }
  }

  function take(id, camera) {
    const type = types[format], high = camera.height >= 720, at = now();
    const recorder = new Recorder(camera.media, { mimeType: type, videoBitsPerSecond: high ? 4_000_000 : camera.height >= 480 ? 2_000_000 : 1_200_000, audioBitsPerSecond: 96_000 });
    const entry = { camera: id, file: '', from: +at, to: 0 };
    let target, size = 0, broken = false, last = Promise.resolve();
    const write = blob => {
      waiting += blob.size; size += blob.size;
      last = last.then(async () => {
        if (!target) {
          target = await folderIO(newFile(camera.name, at, type), late => late.out.abort?.());
          entry.file = target.file;
          made.push(entry);
        }
        await folderIO(target.out.write(blob));
      }).finally(() => { waiting -= blob.size; });
      last.catch(e => fail(problemOf(e)));
      if (waiting > maxWaiting) fail('slow');
    };
    const { promise: done, resolve } = Promise.withResolvers();
    const events = new AbortController(), { signal } = events;
    let timer, stopping = false;
    function close() {
      clearTimeout(timer); events.abort();
      if (!stopping) entry.to = +now();
      // What was written before a failure is still worth keeping.
      last.catch(e => {
        if (e === stalled && target) {
          // Don't race a still-pending write with close or wait on abort.
          target.out.abort?.().catch(() => {});
          target = undefined;
        }
      }).then(() => target && folderIO(target.out.close())).catch(e => fail(problemOf(e))).then(resolve);
      if (stopping) { if (broken) fail('format'); return; }
      if (over || cameras.get(id) !== camera || camera.take !== mine) return;
      // Stopped by itself: this browser can't record that format after all, or the picture changed under it.
      if (broken && !size) { if (types[format] === type && ++format >= types.length) { format--; return fail('format'); } }
      camera.retries = size ? 0 : (camera.retries ?? 0) + 1;
      if (camera.media.active !== false && camera.retries <= types.length) next(id, camera);
    }
    function finish() {
      clearTimeout(timer); recorder.removeEventListener('pause', finish);
      timer = setTimeout(() => { broken = true; close(); }, DRAIN_MS);
      if (recorder.state !== 'inactive') recorder.stop();
    }
    const mine = { stop() {
      if (stopping || signal.aborted) return;
      stopping = true; entry.to = +now();
      // Freeze capture now. Chromium can drop queued audio if stop() runs in
      // the same task that held up the encoder callbacks.
      if (recorder.state !== 'recording') return finish();
      recorder.addEventListener('pause', finish, { signal });
      timer = setTimeout(() => { broken = true; finish(); }, DRAIN_MS);
      try { recorder.pause(); } catch { broken = true; finish(); }
    } };
    recorder.addEventListener('dataavailable', e => { if (e.data.size) write(e.data); }, { signal });
    recorder.addEventListener('error', () => { broken = true; }, { signal });
    recorder.addEventListener('stop', close, { signal });
    recorder.start(CHUNK_MS);
    files.add(done); done.then(() => files.delete(done));
    return mine;
  }
  /** Starts the next file before the last one ends, so that nothing is missed. */
  function next(id, camera, overlap = 0) {
    if (over) return;
    clearTimeout(camera.timer);
    camera.old?.stop();
    const old = camera.old = camera.take;
    try { camera.take = take(id, camera); } catch { return fail('format'); }
    if (old) { if (overlap) setTimeout(() => old.stop(), overlap); else old.stop(); }
    camera.timer = setTimeout(due, segmentMs, id, camera);
  }
  function due(id, camera) { if (held) camera.timer = setTimeout(due, Math.min(OVERLAP_MS, segmentMs), id, camera); else next(id, camera, Math.min(OVERLAP_MS, segmentMs)); }
  function remove(id) {
    const camera = cameras.get(id);
    if (!camera) return;
    cameras.delete(id); clearTimeout(camera.timer); camera.old?.stop(); camera.take?.stop();
  }
  function halt() { over = true; for (const id of [...cameras.keys()]) remove(id); }

  return {
    /** This camera plays. The same picture again changes nothing. */
    add(id, name, media, height) {
      if (over || cameras.get(id)?.media === media) return;
      remove(id);
      const camera = { name, media, height };
      cameras.set(id, camera); next(id, camera);
    },
    /** An MP4 can't change size halfway. */
    resized(id, height) { const c = cameras.get(id); if (c) { c.height = height ?? c.height; next(id, c); } },
    remove,
    count: () => cameras.size,
    /** Every file there is so far, and which part of the time it holds. */
    clips: () => made.map(c => ({ ...c, to: c.to || +now() })),
    /** While held, no file ends because of its length. */
    hold(on) { held = on; },
    /** Ends every file here and goes on in new ones. Resolves when those that ended are complete. */
    async cut() { const ending = [...files]; for (const [id, camera] of cameras) next(id, camera); await Promise.all(ending); },
    /** Resolves when every file is complete. */
    async stop() { halt(); while (files.size) await Promise.all(files); return failure; },
  };
}
