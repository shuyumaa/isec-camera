/** Geometry for the face check. No model code, so it can be tested on its own. */
export const FRAME = 384;                         // the player's page sends square RGB frames of this size
export const FRAME_BYTES = FRAME * FRAME * 3;
export const INPUT = 640;                         // the detector's fixed input, and the size of ISEC's photos
export const PHOTO_BYTES = INPUT * INPUT * 3;
export interface Face { score: number; x: number; y: number; w: number; h: number; /** x,y of: eye, eye, nose, mouth corner, mouth corner, left to right in the picture */ points: number[] }

/** The five points of a face looking straight ahead, in SFace's 112 × 112 input. */
const TEMPLATE = [38.2946, 51.6963, 73.5318, 51.5014, 56.0252, 71.7366, 41.5493, 92.3655, 70.7299, 92.2041];

/** Decodes YuNet's three output scales, best first, one box per face. */
export function decodeFaces(out: (name: string) => Float32Array, min = 0.7): Face[] {
  const faces: Face[] = [];
  for (const s of [8, 16, 32]) {
    const n = INPUT / s, cls = out(`cls_${s}`), obj = out(`obj_${s}`), box = out(`bbox_${s}`), kps = out(`kps_${s}`);
    for (let i = 0; i < n * n; i++) {
      const score = Math.sqrt(Math.min(1, Math.max(0, cls[i]!)) * Math.min(1, Math.max(0, obj[i]!)));
      if (!(score >= min)) continue;
      const c = i % n, r = Math.floor(i / n), w = Math.exp(box[i * 4 + 2]!) * s, h = Math.exp(box[i * 4 + 3]!) * s;
      const points = Array.from({ length: 10 }, (_, k) => (kps[i * 10 + k]! + (k % 2 ? r : c)) * s);
      faces.push({ score, x: (c + box[i * 4]!) * s - w / 2, y: (r + box[i * 4 + 1]!) * s - h / 2, w, h, points });
    }
  }
  faces.sort((a, b) => b.score - a.score);
  return faces.filter((f, i) => !faces.slice(0, i).some(o => overlap(f, o) > 0.3));
}
function overlap(a: Face, b: Face) {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x), h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  if (w <= 0 || h <= 0) return 0;
  return w * h / (a.w * a.h + b.w * b.h - w * h);
}

/**
 * Where the nose sits between the eyes: about 0 looking straight ahead, negative turned towards the picture's left edge,
 * positive towards its right.
 */
export function turn(f: Face): number {
  const [ax, ay, bx, by, nx, ny] = f.points as [number, number, number, number, number, number];
  const dx = bx - ax, dy = by - ay, d2 = dx * dx + dy * dy;
  return d2 ? (((nx - ax) * dx + (ny - ay) * dy) / d2 - 0.5) * 2 : 0;
}

/** Cuts the face out upright at 112 × 112, as planar RGB floats. */
export function align(rgb: Uint8Array, size: number, face: Face): Float32Array {
  // Least-squares similarity transform from the template to the picture.
  const p = face.points, m = (a: number[], o: number) => (a[o]! + a[o + 2]! + a[o + 4]! + a[o + 6]! + a[o + 8]!) / 5;
  const tx = m(TEMPLATE, 0), ty = m(TEMPLATE, 1), px = m(p, 0), py = m(p, 1);
  let a = 0, b = 0, d = 0;
  for (let i = 0; i < 10; i += 2) {
    const u = TEMPLATE[i]! - tx, v = TEMPLATE[i + 1]! - ty, x = p[i]! - px, y = p[i + 1]! - py;
    a += u * x + v * y; b += u * y - v * x; d += u * u + v * v;
  }
  a /= d; b /= d;
  const out = new Float32Array(3 * 112 * 112);
  for (let y = 0, o = 0; y < 112; y++) for (let x = 0; x < 112; x++, o++) {
    const u = x - tx, v = y - ty, sx = a * u - b * v + px, sy = b * u + a * v + py;
    const x0 = Math.floor(sx), y0 = Math.floor(sy), fx = sx - x0, fy = sy - y0;
    for (let k = 0; k < 3; k++) {
      const at = (xx: number, yy: number) => xx < 0 || yy < 0 || xx >= size || yy >= size ? 0 : rgb[(yy * size + xx) * 3 + k]!;
      out[k * 12544 + o] = (at(x0, y0) * (1 - fx) + at(x0 + 1, y0) * fx) * (1 - fy) + (at(x0, y0 + 1) * (1 - fx) + at(x0 + 1, y0 + 1) * fx) * fy;
    }
  }
  return out;
}

/** The face with room around it at 80 × 80, blue, green, red, 0 to 255: what the anti-spoofing model was trained on. */
export function cropAround(rgb: Uint8Array, size: number, f: Face): Float32Array {
  const last = size - 1, scale = Math.min(last / f.h, last / f.w, 2.7), w = f.w * scale, h = f.h * scale;
  const inside = (v: number, max = last) => Math.max(0, Math.min(v, max));
  const left = inside(f.x + f.w / 2 - w / 2, last - w), top = inside(f.y + f.h / 2 - h / 2, last - h), out = new Float32Array(3 * 6400);
  for (let y = 0, o = 0; y < 80; y++) for (let x = 0; x < 80; x++, o++) {
    const sx = inside(left + (x + 0.5) * w / 80 - 0.5), sy = inside(top + (y + 0.5) * h / 80 - 0.5);
    const x0 = Math.floor(sx), y0 = Math.floor(sy), x1 = Math.min(x0 + 1, last), y1 = Math.min(y0 + 1, last), fx = sx - x0, fy = sy - y0;
    for (let k = 0; k < 3; k++) {
      const at = (xx: number, yy: number) => rgb[(yy * size + xx) * 3 + 2 - k]!;
      out[k * 6400 + o] = (at(x0, y0) * (1 - fx) + at(x1, y0) * fx) * (1 - fy) + (at(x0, y1) * (1 - fx) + at(x1, y1) * fx) * fy;
    }
  }
  return out;
}

export interface Look { faces: number; size: number; turn: number }
export type Side = 'left' | 'right';
export type Retake = 'noface' | 'many' | 'small' | 'front' | 'turn' | 'way';
export const MIN_FACE = 70, STRAIGHT = 0.4, TURNED = 0.4;
/** The line between a person and a picture of one, on average over both pictures. */
export const LIVE = 0.5;
/** OpenCV's published line for this SFace model: more alike than this is the same person. */
export const SAME = 0.363;
/** The same between a front and a side view of one person, who has just turned. */
export const SAME_TURNED = 0.3;
/** What's wrong with a pair of pictures, if anything. `way`: they turned, but not to the side that was asked for. */
export function retake(front: Look, side: Look, asked: Side): Retake | undefined {
  const turned = asked === 'left' ? side.turn : -side.turn;
  return !front.faces || !side.faces ? 'noface' : front.faces > 1 || side.faces > 1 ? 'many' : front.size < MIN_FACE ? 'small'
    : Math.abs(front.turn) > STRAIGHT ? 'front' : turned <= -TURNED ? 'way' : turned < TURNED ? 'turn' : undefined;
}

export function cosine(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let ab = 0, aa = 0, bb = 0;
  for (let i = 0; i < a.length; i++) { ab += a[i]! * b[i]!; aa += a[i]! * a[i]!; bb += b[i]! * b[i]!; }
  return aa && bb ? ab / Math.sqrt(aa * bb) : 0;
}
