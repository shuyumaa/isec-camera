import { parentPort } from 'node:worker_threads';
import { readFileSync } from 'node:fs';
import * as ort from 'onnxruntime-web';
import { align, cosine, decodeFaces, turn, INPUT, type Face } from './face-math.js';

/** Runs the models off the main thread, so a check never delays signalling. Keeps no picture and no face between jobs. */
ort.env.wasm.numThreads = 1;
ort.env.logLevel = 'error';
const model = (f: string) => ort.InferenceSession.create(readFileSync(new URL(`../models/${f}`, import.meta.url)), { executionProviders: ['wasm'], logSeverityLevel: 3 });
const [yunet, sface] = await Promise.all([model('yunet.onnx'), model('sface.onnx')]);

async function faces(rgb: Uint8Array): Promise<Face[]> {
  const size = Math.sqrt(rgb.length / 3), n = INPUT * INPUT, input = new Float32Array(3 * n);   // blue, green, red planes; the frame sits top left
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const from = (y * size + x) * 3, to = y * INPUT + x;
    input[to] = rgb[from + 2]!; input[n + to] = rgb[from + 1]!; input[2 * n + to] = rgb[from]!;
  }
  const out = await yunet.run({ [yunet.inputNames[0]!]: new ort.Tensor('float32', input, [1, 3, INPUT, INPUT]) });
  return decodeFaces(name => out[name]!.data as Float32Array);
}
async function features(rgb: Uint8Array, face: Face) {
  const out = await sface.run({ [sface.inputNames[0]!]: new ort.Tensor('float32', align(rgb, Math.sqrt(rgb.length / 3), face), [1, 3, 112, 112]) });
  return out[sface.outputNames[0]!]!.data as Float32Array;
}

export interface Look { faces: number; size: number; turn: number }
export interface Result { photo: Look; front: Look; side: Look; match: number; same: number }
const look = (f: Face[]): Look => ({ faces: f.length, size: f[0] ? Math.min(f[0].w, f[0].h) : 0, turn: f[0] ? turn(f[0]) : 0 });

parentPort!.on('message', async (job: { photo: Uint8Array; front?: Uint8Array; side?: Uint8Array }) => {
  try {
    if (!job.front || !job.side) return parentPort!.postMessage({ look: look(await faces(job.photo)) });
    const [p, f, s] = [await faces(job.photo), await faces(job.front), await faces(job.side)];
    const result: Result = { photo: look(p), front: look(f), side: look(s), match: 0, same: 0 };
    if (p[0] && f[0]) {
      const front = await features(job.front, f[0]);
      result.match = cosine(await features(job.photo, p[0]), front);
      if (s[0]) result.same = cosine(front, await features(job.side, s[0]));
    }
    parentPort!.postMessage({ result });
  } catch (e) { parentPort!.postMessage({ error: (e as Error).message }); }
});
parentPort!.postMessage({ ready: true });
