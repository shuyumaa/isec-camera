// The logic of face-trial.mjs, without pictures or models. Unit-tested.
import { LIVE, SAME, SAME_TURNED, retake } from '../src/face-math.ts';

/** What the server does with a pair of pictures: see submit() in src/face.ts. `photo`: there is no single face in the photo to compare with. */
export function outcome(r, asked) {
  if (r.photo.faces !== 1) return 'photo';
  const poor = retake(r.front, r.side, asked);
  if (poor) return poor === 'way' ? 'miss' : 'retake';
  if (r.live < LIVE) return 'admin';
  return r.match >= SAME && r.same >= SAME_TURNED ? 'pass' : 'miss';
}

const FILE = /^([^/]+)\/([a-z0-9]+)(?:-(front|left|right))?\.(?:jpe?g|png|webp)$/i;
/**
 * What to compare: `<person>/photo.jpg` with `<person>/<light>-front.jpg` and `-left` or `-right`. Pictures of the light `screen` show
 * the person on a phone or a monitor. `others`: with how many other people's photos each person is compared too.
 */
export function plan(files, table, others) {
  const [, ...lines] = table.trim().split(/\r?\n/), groups = new Map(lines.map(l => l.split(',').map(x => x.trim())));
  const people = new Map(), tries = [], problems = [];
  for (const file of files) {
    const m = FILE.exec(file);
    if (!m) continue;
    const [, who, light, view] = m;
    if (!people.has(who)) people.set(who, { photo: null, lights: new Map() });
    const p = people.get(who);
    if (!view) { if (light === 'photo') p.photo = file; continue; }
    p.lights.set(light, { ...p.lights.get(light), ...(view === 'front' ? { front: file } : { side: file, asked: view }) });
  }
  const names = [...people.keys()];
  names.forEach((who, i) => {
    const { photo, lights } = people.get(who), group = groups.get(who) ?? '?';
    if (!groups.has(who)) problems.push(`${who} isn’t in people.csv`);
    if (!photo) problems.push(`${who} has no photo`);
    const whole = [...lights].filter(([light, x]) => x.front && x.side || !problems.push(`${who} needs a front and a turned picture for “${light}”`));
    if (!lights.size) problems.push(`${who} has no pictures from a camera`);
    const add = (kind, reference, [light, x]) => tries.push({ who, photo: reference, ...x, light, group, kind });
    if (photo) for (const x of whole) add(x[0] === 'screen' ? 'screen' : 'same', photo, x);
    const real = whole.find(([light]) => light !== 'screen');
    if (real) for (const other of [...names.slice(i + 1), ...names.slice(0, i)].filter(n => people.get(n).photo).slice(0, others)) add('other', people.get(other).photo, real);
  });
  return { tries, problems };
}

/** The highest true rate that still gives this few, 19 times out of 20: a clean result in ten tries proves little. */
export function atMost(hits, tries) {
  if (hits >= tries) return 1;
  let lo = hits / tries, hi = 1;
  const chance = p => { let sum = 0, term = (1 - p) ** tries; for (let k = 0; k <= hits; k++) { sum += term; term *= (tries - k) / (k + 1) * p / (1 - p); } return sum; };
  for (let i = 0; i < 40; i++) { const mid = (lo + hi) / 2; if (chance(mid) > .05) lo = mid; else hi = mid; }
  return hi;
}

const percent = x => `${Math.round(x * 100)}%`, count = (rows, what) => rows.filter(r => r.outcome === what).length;
export function report(rows) {
  const of = kind => rows.filter(r => r.kind === kind), same = of('same'), lines = [];
  const rate = g => count(g, 'pass') / g.length;
  const wrong = (title, g) => g.length && lines.push(`${title}: ${count(g, 'pass')} of ${g.length} passed. The true rate may be as high as ${percent(atMost(count(g, 'pass'), g.length))}.`);
  lines.push(`Right person: ${count(same, 'pass')} of ${same.length} passed, ${count(same, 'miss')} missed, ${count(same, 'admin')} went to an admin, ${count(same, 'retake')} had to be taken again, ${count(same, 'photo')} had no usable photo.`);
  for (const by of ['group', 'light']) {
    const parts = [...Map.groupBy(same, r => r[by])].sort((a, b) => rate(a[1]) - rate(b[1]));
    if (parts.length > 1) { lines.push(`By ${by}:`); for (const [name, g] of parts) lines.push(`  ${name} ${count(g, 'pass')} of ${g.length}`); }
  }
  wrong('Wrong person', of('other')); wrong('Phone or screen', of('screen'));
  const scores = kind => of(kind).map(r => r.score).filter(s => s !== null), [mine, theirs] = [scores('same'), scores('other')];
  if (mine.length && theirs.length) lines.push(`Lowest score of a right person ${Math.min(...mine).toFixed(2)}, highest of a wrong one ${Math.max(...theirs).toFixed(2)}. The line is at ${SAME}.`);
  return lines.join('\n');
}
