// The recordings of one moment or match as a timeline for a video editor: every camera on its own track, where it was at that time.
// Final Cut Pro 7's XML, which Premiere Pro and DaVinci Resolve both import. No DOM: unit-tested in Node.
import { folderIO } from './record-core.js';

const FPS = 30;
const text = s => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const RATE = `<rate><timebase>${FPS}</timebase><ntsc>FALSE</ntsc></rate>`;

/**
 * `clips`: [{ camera, file, from, to }], one for each file. `marks`: [{ at, name }]. Times in ms. The page can't know where the folder
 * is, so files are named without it: the editor asks for the first one and finds the others beside it.
 */
export function timeline({ name, clips, marks }) {
  if (!clips.length) return '';
  const start = Math.min(...clips.map(c => c.from)), end = Math.max(...clips.map(c => c.to)), frame = at => Math.round((at - start) / 1000 * FPS), tracks = new Map();
  for (const c of clips.toSorted((a, b) => a.from - b.from)) tracks.set(c.camera, [...tracks.get(c.camera) ?? [], c]);
  let n = 0;
  const placed = [...tracks.values()].sort((a, b) => a[0].file.localeCompare(b[0].file)).map((track, t) => track.map((c, i) => {
    // Two files of a camera overlap by a second: the next one takes over where it begins.
    const from = frame(c.from), to = Math.min(frame(c.to), track[i + 1] ? frame(track[i + 1].from) : Infinity);
    return { ...c, from, to, whole: frame(c.to) - from, id: ++n, track: t + 1, place: i + 1 };
  }).filter(c => c.to > c.from));
  const link = (c, kind) => `<link><linkclipref>${kind}-${c.id}</linkclipref><mediatype>${kind}</mediatype><trackindex>${c.track}</trackindex><clipindex>${c.place}</clipindex></link>`;
  const item = (c, kind) => `<clipitem id="${kind}-${c.id}"><name>${text(c.file)}</name><duration>${c.whole}</duration>${RATE}<start>${c.from}</start><end>${c.to}</end><in>0</in><out>${c.to - c.from}</out>`
    + (kind === 'video' ? `<file id="file-${c.id}"><name>${text(c.file)}</name><pathurl>${encodeURIComponent(c.file)}</pathurl>${RATE}<duration>${c.whole}</duration><media><video/><audio/></media></file>`
      : `<file id="file-${c.id}"/><sourcetrack><mediatype>audio</mediatype><trackindex>1</trackindex></sourcetrack>`)
    + `${link(c, 'video')}${link(c, 'audio')}</clipitem>`;
  const kinds = kind => placed.map(track => `<track>${track.map(c => item(c, kind)).join('')}</track>`).join('\n');
  const day = new Date(start), clock = [day.getHours(), day.getMinutes(), day.getSeconds()], two = x => String(x).padStart(2, '0');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE xmeml>
<xmeml version="5"><sequence><name>${text(name)}</name><duration>${frame(end)}</duration>${RATE}
<timecode>${RATE}<string>${clock.map(two).join(':')}:00</string><frame>${(clock[0] * 3600 + clock[1] * 60 + clock[2]) * FPS}</frame><displayformat>NDF</displayformat></timecode>
${marks.filter(m => m.at >= start && m.at <= end).map(m => `<marker><name>${text(m.name)}</name><in>${frame(m.at)}</in><out>-1</out></marker>`).join('\n')}
<media><video><format><samplecharacteristics>${RATE}<width>1920</width><height>1080</height></samplecharacteristics></format>
${kinds('video')}</video>
<audio>
${kinds('audio')}</audio></media></sequence></xmeml>
`;
}

/** A failed checkpoint must not prevent a final save or retry. */
export function timelineQueue(write) {
  let tail = Promise.resolve(true);
  return () => {
    tail = tail.then(() => write()).then(() => true, () => false);
    return tail;
  };
}

/** Puts text into a file there. The old one stays until the new one is complete. */
export async function writeText(folder, name, body) {
  const file = await folderIO(folder.getFileHandle(name, { create: true }));
  const out = await folderIO(file.createWritable(), late => late.abort?.());
  try { await folderIO(out.write(new Blob([body]))); await folderIO(out.close()); }
  catch (e) { out.abort?.().catch(() => {}); throw e; }
}
