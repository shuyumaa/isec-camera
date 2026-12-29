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

// A grid can save a full match and reaction clips at once. Encode each
// MediaStream once. Both outputs need a complete container, including its
// header, so joining later or cutting a clip starts a new file for both.
function capture(media, height, types, Recorder, now, pool) {
  const outputs = new Set();
  // Give simultaneous clip buffers different rollover times. Keep the
  // one-second overlap, but avoid ten extra encoders in that same second.
  const phase = ((pool?.size ?? 0) % 10) * (OVERLAP_MS + 100);
  let current, previous, timer, retries = 0, format = 0;
  const fail = () => { for (const output of [...outputs]) output.fail('format'); };
  function begin() {
    const type = types[format], at = now();
    const recorder = new Recorder(media, { mimeType: type, videoBitsPerSecond: height >= 720 ? 4_000_000 : height >= 480 ? 2_000_000 : 1_200_000, audioBitsPerSecond: 96_000 });
    const files = [];
    const events = new AbortController(), { signal } = events;
    let drain, elapsed, stopping = false, broken = false, written = false, joining = true;
    function close() {
      if (signal.aborted) return;
      clearTimeout(drain); events.abort();
      for (const file of files) file.close();
      if (stopping) {
        if (broken || (!written && elapsed >= CHUNK_MS)) {
          for (const file of files) file.fail('format');
        }
        return;
      }
      if (current !== take || !outputs.size || media.active === false) return;
      if (broken && !written && ++format >= types.length) return fail();
      retries = written ? 0 : retries + 1;
      if (retries <= types.length) rotate();
      else fail();
    }
    function finish() {
      clearTimeout(drain); recorder.removeEventListener('pause', finish);
      drain = setTimeout(() => { broken = true; close(); }, DRAIN_MS);
      if (recorder.state !== 'inactive') recorder.stop();
    }
    const take = {
      attach(output) {
        if (!joining || written || stopping || signal.aborted) return false;
        files.push(output.open(at, type));
        return true;
      },
      stop() {
        if (stopping || signal.aborted) return;
        stopping = true;
        elapsed = +now() - +at;
        for (const file of files) file.end();
        // Pause first so Chromium drains queued audio before stop().
        if (recorder.state !== 'recording') return finish();
        recorder.addEventListener('pause', finish, { signal });
        drain = setTimeout(() => { broken = true; finish(); }, DRAIN_MS);
        try { recorder.pause(); } catch { broken = true; finish(); }
      },
    };
    recorder.addEventListener('dataavailable', e => {
      if (!e.data.size) return;
      written = true;
      for (const file of files) file.write(e.data);
    }, { signal });
    recorder.addEventListener('error', () => { broken = true; }, { signal });
    recorder.addEventListener('stop', close, { signal });
    recorder.start(CHUNK_MS);
    for (const output of outputs) take.attach(output);
    // Only the two synchronous calls for the same frame can share a start.
    queueMicrotask(() => { joining = false; });
    return take;
  }
  function schedule(stagger = false) {
    clearTimeout(timer);
    const ms = Math.min(...Array.from(outputs, o => o.segmentMs));
    function due() {
      if ([...outputs].some(o => o.held())) timer = setTimeout(due, Math.min(OVERLAP_MS, ms));
      else rotate(Math.min(OVERLAP_MS, ms));
    }
    const early = stagger && outputs.size > 1 ? Math.min(phase, ms / 3) : 0;
    timer = setTimeout(due, ms - early);
  }
  function rotate(overlap = 0, joining = undefined) {
    if (!outputs.size) return;
    const old = current;
    try { current = begin(); } catch {
      // A new destination must not take down an existing recording.
      if (!old || !joining) return fail();
      outputs.delete(joining);
      return joining.fail('format');
    }
    previous?.stop();
    previous = old;
    if (old) { if (overlap) setTimeout(old.stop, overlap); else old.stop(); }
    schedule(!overlap);
  }
  return {
    join(output) {
      outputs.add(output);
      if (current?.attach(output)) schedule(true);
      else rotate(0, output);
    },
    leave(output) {
      if (!outputs.delete(output)) return;
      clearTimeout(timer);
      previous?.stop(); current?.stop();
      previous = current = undefined;
      if (!outputs.size) pool?.delete(media);
      // Stop, reconnect and resize can affect both outputs in one task.
      // Avoid opening an empty replacement if the other output is leaving too.
      else queueMicrotask(() => { if (!current) rotate(); });
    },
    resize(value) {
      height = value ?? height;
      rotate();
    },
    cut: () => rotate(),
  };
}

/**
 * One file per camera, and a new one every few minutes: a file is only complete once it is closed, so a crash costs the last one.
 * `onProblem` gets 'full', 'blocked', 'slow' or 'format' once, when recording has stopped by itself.
 */
export function createRecording({ folder, types, onProblem, Recorder = globalThis.MediaRecorder, now = () => new Date(), segmentMs = SEGMENT_MS, maxWaiting = MAX_WAITING, pool = undefined }) {
  const cameras = new Map(), files = new Set(), names = new Set();
  const made = [];   // { camera, file, from, to }, `to` once it has ended
  let over = false, held = false, waiting = 0;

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

  function open(id, name, at, type) {
    const entry = { camera: id, file: '', from: +at, to: 0 };
    let target, last = Promise.resolve();
    const write = blob => {
      waiting += blob.size;
      last = last.then(async () => {
        if (!target) {
          target = await folderIO(newFile(name, at, type), late => late.out.abort?.());
          entry.file = target.file;
          made.push(entry);
        }
        await folderIO(target.out.write(blob));
      }).finally(() => { waiting -= blob.size; });
      last.catch(e => fail(problemOf(e)));
      if (waiting > maxWaiting) fail('slow');
    };
    const { promise: done, resolve } = Promise.withResolvers();
    files.add(done); done.then(() => files.delete(done));
    function close() {
      entry.to ||= +now();
      // What was written before a failure is still worth keeping.
      last.catch(e => {
        if (e === stalled && target) {
          // Don't race a still-pending write with close or wait on abort.
          target.out.abort?.().catch(() => {});
          target = undefined;
        }
      }).then(() => target && folderIO(target.out.close())).catch(e => fail(problemOf(e))).then(resolve);
    }
    return { write, close, end: () => { entry.to = +now(); }, fail };
  }
  function remove(id) {
    const camera = cameras.get(id);
    if (!camera) return;
    cameras.delete(id);
    camera.source.leave(camera.output);
  }
  function halt() { over = true; for (const id of [...cameras.keys()]) remove(id); }

  return {
    /** This camera plays. The same picture again changes nothing. */
    add(id, name, media, height) {
      if (over || cameras.get(id)?.media === media) return;
      remove(id);
      const source = pool?.get(media) ?? capture(media, height, types, Recorder, now, pool);
      pool?.set(media, source);
      const output = { open: (at, type) => open(id, name, at, type), segmentMs, held: () => held, fail };
      cameras.set(id, { media, source, output });
      source.join(output);
    },
    /** An MP4 can't change size halfway. */
    resized(id, height) { cameras.get(id)?.source.resize(height); },
    remove,
    count: () => cameras.size,
    /** Every file there is so far, and which part of the time it holds. */
    clips: () => made.map(c => ({ ...c, to: c.to || +now() })),
    /** While held, no file ends because of its length. */
    hold(on) { held = on; },
    /** Ends every file here and goes on in new ones. Resolves when those that ended are complete. */
    async cut() { const ending = [...files]; for (const camera of cameras.values()) camera.source.cut(); await Promise.all(ending); },
    /** Resolves when every file is complete. */
    async stop() { halt(); while (files.size) await Promise.all(files); return failure; },
  };
}
