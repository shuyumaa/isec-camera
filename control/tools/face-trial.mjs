// Runs the player check on a folder of pictures of people who agreed to it. See docs/face-trial.md. Nothing leaves this computer.
//   npm run build && npm install --no-save sharp && node tools/face-trial.mjs <folder> [--others 5]
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { createEngine } from '../dist/face.js';
import { FRAME, INPUT } from '../dist/face-math.js';
import { outcome, plan, report } from './face-trial-core.mjs';

const { positionals: [folder], values: { others } } = parseArgs({ allowPositionals: true, options: { others: { type: 'string', default: '5' } } });
if (!folder) { console.error('usage: node tools/face-trial.mjs <folder> [--others 5]'); process.exit(2); }
const sharp = await import('sharp').then(m => m.default, () => { console.error('Run this first: npm install --no-save sharp'); process.exit(1); });

const files = readdirSync(folder, { recursive: true, encoding: 'utf8' }).map(f => f.replaceAll('\\', '/')).sort();
const { tries, problems } = plan(files, readFileSync(join(folder, 'people.csv'), 'utf8'), Number(others));
for (const p of problems) console.error(p);
/** The middle square, as the player's page and ISEC's photos are cut. */
const picture = async (file, size) => new Uint8Array(await sharp(join(folder, file)).rotate().resize(size, size, { fit: 'cover' }).removeAlpha().toColourspace('srgb').raw().toBuffer());

const rows = [], left = [...tries.entries()];
await Promise.all(Array.from({ length: Math.min(4, Math.max(1, availableParallelism() - 1)) }, async () => {
  const engine = createEngine();
  for (let next = left.shift(); next; next = left.shift()) {
    const [i, t] = next, [photo, front, side] = await Promise.all([picture(t.photo, INPUT), picture(t.front, FRAME), picture(t.side, FRAME)]);
    const r = await engine.compare(photo, front, side, t.asked), said = outcome(r, t.asked);
    rows[i] = { ...t, outcome: said, score: said === 'pass' || said === 'miss' && r.match ? r.match : null, turned: r.same, live: r.live };
    process.stderr.write(`\r${rows.filter(Boolean).length} of ${tries.length}`);
  }
  engine.close();
}));
process.stderr.write('\n');
writeFileSync(join(folder, 'results.csv'), ['who,group,light,kind,photo,outcome,score,turned,live', ...rows.map(r => [r.who, r.group, r.light, r.kind, r.photo, r.outcome, r.score ?? '', r.turned, r.live].join())].join('\n') + '\n');
console.log(report(rows));
