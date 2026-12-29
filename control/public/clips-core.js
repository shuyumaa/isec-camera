// Clips of a moment: every camera from before it until just after. Kept in memory until there is one. No DOM: unit-tested in Node.
import { createRecording, problemOf, safe, time } from './record-core.js';
import { timeline as timelineOf, writeText } from './timeline-core.js';

const SEGMENT_MS = 30_000, BEFORE_MS = 15_000, AFTER_MS = 8000, KEEP_MS = 30_000;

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
export function createClips({ folder, types, onProblem, onSaved, onTimelineFailure, Recorder = undefined, now = () => new Date(), timeline = timelineOf }) {
  const kept = memory(() => +now());
  let due, over = false;
  const fail = why => { if (over) return; over = true; clearTimeout(due?.timer); recording.stop(); onProblem(why); };
  const recording = createRecording({ folder: kept, types, Recorder, now, segmentMs: SEGMENT_MS, onProblem: fail });

  async function write() {
    const { at, titles, marks } = due; due = undefined;
    const files = [...kept.files].filter(([, f]) => f.to > at - BEFORE_MS), name = safe(`${time(at)} ${[...titles].join(', ')}`);
    if (!files.length) return;
    try {
      const dir = await folder.getDirectoryHandle(name, { create: true });
      const outcomes = await Promise.allSettled(files.map(async ([n, f]) => { const out = await (await dir.getFileHandle(n, { create: true })).createWritable(); await out.write(new Blob(f.parts)); await out.close(); }));
      for (const outcome of outcomes) if (outcome.status === 'rejected') throw outcome.reason;
      const xml = timeline({ name, clips: recording.clips().filter(c => files.some(([n]) => n === c.file)), marks });
      const saveXML = async () => {
        try { await writeText(dir, 'Timeline.xml', xml); }
        catch (e) { if (!onTimelineFailure) throw e; return false; }
        onSaved(name);
        return true;
      };
      if (!await saveXML()) onTimelineFailure(saveXML);
    } catch (e) { fail(problemOf(e)); }
  }
  let pending = Promise.resolve();
  function finish() {
    pending = pending.then(async () => { await recording.cut(); recording.hold(false); if (due) await write(); });
  }

  return {
    add: recording.add, resized: recording.resized, remove: recording.remove, count: recording.count,
    /** Another one before this is written joins it. */
    save(title) {
      if (over) return;
      if (due) { due.titles.add(title); due.marks.push({ at: +now(), name: title }); return; }
      recording.hold(true);
      due = { at: now(), titles: new Set([title]), marks: [{ at: +now(), name: title }], timer: setTimeout(finish, AFTER_MS) };
    },
    /** Resolves once the clip that is due, if any, is written. */
    async stop() { clearTimeout(due?.timer); await pending; const problem = await recording.stop(); if (problem) fail(problem); if (!over && due) await write(); over = true; },
    kept: () => kept.files.size,
  };
}
