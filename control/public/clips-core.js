// Clips of a moment: every camera from before it until just after. Kept in memory until there is one. No DOM: unit-tested in Node.
import { createRecording, folderIO, problemOf, safe, time } from './record-core.js';
import { timeline as timelineOf, writeText } from './timeline-core.js';

const SEGMENT_MS = 30_000, BEFORE_MS = 15_000, AFTER_MS = 8000, KEEP_MS = 30_000;
const MAX_PENDING = 4;   // about a minute of footage at the fastest clip rate

/** What the folder of a moment is called, after its time. */
export const titleOf = ({ kind, name, versus }) => `${name} ${kind === 'ace' ? 'ace' : `1v${versus}`}`;

/** A folder that forgets, for createRecording to write to. */
function memory(now) {
  const files = new Map();   // name → { parts, to }, `to` once it is complete
  return {
    files,
    async getFileHandle(name, { create = false } = {}) {
      if (!files.has(name)) { if (!create) throw Object.assign(new Error('none'), { name: 'NotFoundError' }); files.set(name, { parts: [] }); }
      const file = files.get(name);
      return { async createWritable() { return {
        async write(blob) { file.parts.push(blob); },
        async close() { file.to = now(); for (const [n, f] of files) if (f.to < file.to - KEEP_MS) files.delete(n); },
      }; } };
    },
  };
}

/**
 * Records all the time, in files of half a minute, and keeps the last ones. `save` writes those around this moment into a folder of
 * their own, once the reaction to it is over. One that is about to end waits for that, so no file ends at the moment itself.
 */
export function createClips({ folder, types, pool = undefined, onProblem, onSaved, onTimelineFailure, Recorder = undefined, now = () => new Date(), timeline = timelineOf }) {
  const kept = memory(() => +now());
  let due, failed = false, stopping = false, queued = 0;
  const fail = why => { if (failed) return; failed = true; clearTimeout(due?.timer); recording.stop(); onProblem(why); };
  const recording = createRecording({ folder: kept, types, pool, Recorder, now, segmentMs: SEGMENT_MS, onProblem: fail });

  async function capture(moment, last) {
    // Keep references to the pre-roll while the final chunks arrive.
    const before = new Map(kept.files), end = +now();
    recording.hold(false);
    const problem = await (last ? recording.stop() : recording.cut());
    if (problem) fail(problem);
    const clips = recording.clips().filter(c => c.from < end && c.to > moment.at - BEFORE_MS);
    const files = [];
    for (const { file } of clips) {
      const saved = before.get(file) ?? kept.files.get(file);
      if (saved?.to === undefined || !saved.parts.length) { fail('format'); continue; }
      files.push([file, saved.parts]);
    }
    return { ...moment, clips, files, incomplete: failed };
  }
  async function write({ at, titles, marks, clips, files, incomplete }) {
    if (!files.length) return;
    const name = safe(`${time(at)} ${[...titles].join(', ')}`);
    try {
      // Allow a longer wait behind another large clip on a slow drive.
      const dir = await folderIO(folder.getDirectoryHandle(name, { create: true }), undefined, 90_000);
      const outcomes = await Promise.allSettled(files.map(async ([n, parts]) => {
        const file = await folderIO(dir.getFileHandle(n, { create: true }));
        const out = await folderIO(file.createWritable(), late => late.abort?.());
        try { await folderIO(out.write(new Blob(parts)), undefined, 90_000); await folderIO(out.close()); }
        catch (error) { out.abort?.().catch(() => {}); throw error; }
      }));
      for (const outcome of outcomes) if (outcome.status === 'rejected') throw outcome.reason;
      if (incomplete) return;   // Keep usable files even when one camera failed.
      const xml = timeline({ name, clips, marks });
      const saveXML = async () => {
        try { await writeText(dir, 'Timeline.xml', xml); }
        catch (e) { if (!onTimelineFailure) throw e; return false; }
        if (!failed) onSaved(name);
        return true;
      };
      if (!await saveXML()) onTimelineFailure(saveXML);
    } catch (e) { fail(problemOf(e)); }
  }
  let pending = Promise.resolve();
  function finish(last = false) {
    // A later mark belongs to a fresh clip. Only disk writes wait in line.
    const moment = due; due = undefined;
    const ready = capture(moment, last).catch(() => { fail('format'); return null; });
    queued++;
    pending = pending.then(async () => {
      const clip = await ready;
      if (clip) await write(clip);
    }).finally(() => { queued--; });
  }

  return {
    add: recording.add, resized: recording.resized, remove: recording.remove, count: recording.count,
    /** Another one before this is written joins it. */
    save(title) {
      if (failed || stopping) return;
      if (due) { due.titles.add(title); due.marks.push({ at: +now(), name: title }); return; }
      if (queued >= MAX_PENDING) return fail('slow');
      recording.hold(true);
      due = { at: now(), titles: new Set([title]), marks: [{ at: +now(), name: title }], timer: setTimeout(finish, AFTER_MS) };
    },
    /** Resolves once the clip that is due, if any, is written. */
    async stop() {
      stopping = true; clearTimeout(due?.timer);
      // A slow save must never extend capture beyond Stop.
      if (due) finish(true);
      else {
        const problem = await recording.stop();
        if (problem) fail(problem);
      }
      await pending;
    },
    kept: () => kept.files.size,
  };
}
