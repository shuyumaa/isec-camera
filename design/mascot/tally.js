// Paints Tally, the setup mascot, on a 2D canvas. Run draw.cjs to export the poses: the site's to control/public/, the guides' to design/mascot/guide/.
// Units are 1/1000 of the canvas. Light comes from the top left. Every form gets a base, a shade and a lit edge.
const C = {
  rust: '#d9602b', rustD: '#b3441c', rustL: '#f08a4b',
  cream: '#fff3e2', creamD: '#efd3b4', coco: '#5f3428', cocoD: '#42221a', cocoL: '#86523f',
  ink: '#22120e', white: '#ffffff', blush: '#ff9d7a', tongue: '#f0686a', tongueD: '#c9484f', mouth: '#5a1a1c',
  gear: '#23252b', gearD: '#121317', gearL: '#4a4e59', pad: '#3a3d46', mint: '#4fd1b5', mintD: '#2ea28a',
  sky: '#7fc4ff', skyD: '#4d97dc', gold: '#ffc845', goldD: '#e39f18', paper: '#fdfdfb', paperD: '#dfe3ea',
};
let g;
/** Smooth closed or open outline through points [x, y, corner?]. */
function outline(pts, closed = true) {
  const p = new Path2D(), n = pts.length, at = i => closed ? pts[(i + n) % n] : pts[Math.max(0, Math.min(n - 1, i))];
  p.moveTo(pts[0][0], pts[0][1]);
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const a = at(i - 1), b = at(i), c = at(i + 1), d = at(i + 2), k = 0.19;
    const b1 = b[2] ? [b[0] + (c[0] - b[0]) * .3, b[1] + (c[1] - b[1]) * .3] : [b[0] + (c[0] - a[0]) * k, b[1] + (c[1] - a[1]) * k];
    const c1 = c[2] ? [c[0] + (b[0] - c[0]) * .3, c[1] + (b[1] - c[1]) * .3] : [c[0] - (d[0] - b[0]) * k, c[1] - (d[1] - b[1]) * k];
    p.bezierCurveTo(b1[0], b1[1], c1[0], c1[1], c[0], c[1]);
  }
  if (closed) p.closePath();
  return p;
}
const mirror = half => outline([...half, ...half.slice().reverse().filter(q => Math.abs(q[0]) > 1).map(q => [-q[0], q[1], q[2]])]);
const oval = (x, y, rx, ry = rx, a = 0) => { const p = new Path2D(); p.ellipse(x, y, rx, ry, a, 0, 7); return p; };
const box = (x, y, w, h, r) => { const p = new Path2D(); p.roundRect(x, y, w, h, r); return p; };
const fill = (p, c) => { g.fillStyle = c; g.fill(p); };
const inside = (p, f) => { g.save(); g.clip(p); f(); g.restore(); };
const at = (x, y, a, f, sx = 1, sy = sx) => { g.save(); g.translate(x, y); g.rotate(a); g.scale(sx, sy); f(); g.restore(); };
const line = (pts, w, c, cap = 'round') => { g.lineWidth = w; g.strokeStyle = c; g.lineCap = cap; g.lineJoin = 'round'; g.stroke(outline(pts, false)); };
/** A form: the shade shows where the lit shape, moved towards the light, no longer covers it. */
function form(p, base, shade, lit, d = 16) {
  inside(p, () => {
    fill(p, shade);
    g.save(); g.translate(-d, -d * 1.1); fill(p, base); g.restore();
    if (lit) { g.save(); g.globalAlpha = .8; g.lineWidth = d * .9; g.strokeStyle = lit; g.translate(d * .15, d * .2);
      g.beginPath(); g.rect(-900, -900, 900 + d * 2, 1800); g.clip(); g.stroke(p); g.restore(); }
  });
}
/** A tapered limb from thick strokes: shade, base and a lit side. */
function limb(pts, w, base, shade, lit) {
  line(pts, w, shade);
  g.save(); g.translate(-w * .07, -w * .07); line(pts, w * .84, base); g.restore();
  if (lit) { g.save(); g.globalAlpha = .55; g.translate(-w * .24, -w * .12); line(pts, w * .12, lit); g.restore(); }
}
function paw(x, y, r, a, pads) {
  at(x, y, a, () => {
    const p = outline([[0, -r], [r * .85, -r * .7], [r * 1.08, r * .15], [r * .7, r * .95], [0, r * 1.08], [-r * .7, r * .95], [-r * 1.08, r * .15], [-r * .85, -r * .7]]);
    form(p, C.coco, C.cocoD, C.cocoL, r * .16);
    if (pads) {
      fill(outline([[0, -r * .1], [r * .42, r * .2], [r * .3, r * .55], [0, r * .5], [-r * .3, r * .55], [-r * .42, r * .2]]), C.blush);
      for (const [dx, dy] of [[-.55, -.28], [-.2, -.56], [.2, -.56], [.55, -.28]]) fill(oval(dx * r, dy * r, r * .15, r * .19, dx * .5), C.blush);
    } else for (const dx of [-.3, .3]) line([[dx * r, r * .55], [dx * r * 1.05, r * .92]], r * .09, C.cocoD);
  });
}

/** A bushy ringed tail along a spine. */
function bushy(spine, widths) {
  const L = [], R = [], n = spine.length;
  const dir = i => { const a = spine[Math.max(0, i - 1)], b = spine[Math.min(n - 1, i + 1)], l = Math.hypot(b[0] - a[0], b[1] - a[1]); return [(b[0] - a[0]) / l, (b[1] - a[1]) / l]; };
  spine.forEach(([x, y], i) => { const [dx, dy] = dir(i), w = widths[i]; L.push([x - dy * w, y + dx * w]); R.push([x + dy * w, y - dx * w]); });
  const tip = spine[n - 1], td = dir(n - 1), W = widths[n - 1];
  const p = outline([...L, [tip[0] + td[0] * W * 1.25, tip[1] + td[1] * W * 1.25, 1], ...R.reverse()]);
  form(p, C.rust, C.rustD, C.rustL, 20);
  inside(p, () => {
    for (let i = 1; i < n; i += 2) {
      const [x, y] = spine[i], [dx, dy] = dir(i), w = widths[i] * 1.25, t = i === n - 1 ? 90 : 24;
      const q = outline([[x - dy * w - dx * t, y + dx * w - dy * t], [x + dx * -t * .1 - dx * t, y - dy * t * 1.1], [x + dy * w - dx * t, y - dx * w - dy * t],
        [x + dy * w + dx * t, y - dx * w + dy * t], [x + dx * t * 1.5, y + dy * t * 1.5], [x - dy * w + dx * t, y + dx * w + dy * t]]);
      g.globalAlpha = .92; fill(q, i === n - 1 ? C.coco : C.cream); g.globalAlpha = 1;
    }
    g.globalAlpha = .22; g.translate(26, 30); g.lineWidth = 46; g.strokeStyle = C.ink; g.stroke(p); g.globalAlpha = 1;
  });
}

function body({ x = 500, y = 720, lean = 0, squash = 1 } = {}) {
  at(x, y, lean, () => {
    const p = mirror([[0, -190], [96, -168], [142, -60], [150, 60], [118, 158], [0, 182]]);
    form(p, C.coco, C.cocoD, C.cocoL, 18);
    inside(p, () => {
      const chest = mirror([[0, -200], [92, -170], [84, -96], [58, -60, 1], [48, -30], [22, -16, 1], [0, 16, 1]]);
      form(chest, C.rust, C.rustD, null, 12);
      const bib = mirror([[0, -200], [56, -180], [50, -126], [30, -112, 1], [20, -88], [0, -66, 1]]);
      form(bib, C.cream, C.creamD, null, 9);
    });
  }, 1, squash);
}
function foot(x, y, a, sole) {
  at(x, y, a, () => {
    const p = outline([[-58, -34], [0, -52], [58, -34], [72, 14], [44, 44], [0, 50], [-44, 44], [-72, 14]]);
    form(p, C.coco, C.cocoD, C.cocoL, 11);
    if (sole) { fill(outline([[0, -8], [30, 6], [20, 30], [0, 26], [-20, 30], [-30, 6]]), C.blush); for (const dx of [-36, -13, 13, 36]) fill(oval(dx, -24 + Math.abs(dx) * .28, 8, 10), C.blush); }
    else for (const dx of [-24, 0, 24]) line([[dx, 22], [dx * 1.08, 40]], 6, C.cocoD);
  });
}

function eye(side, kind, look = [0, 0]) {
  at(side * 92, 8, 0, () => {
    if (kind === 'happy') return line([[-38, 12], [-22, -16], [0, -26], [22, -16], [38, 12]], 15, C.ink);
    if (kind === 'sleep') { line([[-38, -4], [-20, 14], [0, 19], [20, 14], [38, -4]], 14, C.ink); line([[side * 34, 3], [side * 48, 11]], 10, C.ink); return; }
    if (kind === 'wink') return line([[-side * 36, 14], [0, -4], [side * 38, 2]], 15, C.ink);
    const big = kind === 'wide' ? 1.13 : 1, white = oval(0, 0, 45 * big, 55 * big);
    fill(white, C.white);
    inside(white, () => {
      g.globalAlpha = .35; fill(oval(0, -62, 60, 34), '#c3a7a0'); g.globalAlpha = 1;
      const [lx, ly] = look;
      at(-side * 6 + lx * 13, 4 + ly * 14, 0, () => {
        fill(oval(0, 0, 33, 40), C.ink);
        inside(oval(0, 0, 33, 40), () => { g.globalAlpha = .9; fill(oval(0, 26, 27, 22), '#7a3a1e'); g.globalAlpha = 1; });
        fill(oval(-10, -15, 12, 14), C.white); fill(oval(12, 13, 6, 7), C.white);
      });
      if (kind === 'sad') { fill(outline([[-70, -80], [70, -80], [70, side > 0 ? -4 : -34], [0, -28], [-70, side > 0 ? -34 : -4]]), C.rust); }
      if (kind === 'calm') fill(box(-70, -90, 140, 70, 0), C.rust);
    });
    if (kind === 'calm') line([[-46, -18], [0, -24], [46, -18]], 9, C.coco);
  });
}
function mouth(kind) {
  if (kind === 'open' || kind === 'laugh') {
    const w = kind === 'laugh' ? 58 : 44, h = kind === 'laugh' ? 72 : 52;
    const p = outline([[-w, 0, 1], [0, 12], [w, 0, 1], [w * .72, h * .7], [0, h], [-w * .72, h * .7]]);
    fill(p, C.mouth);
    inside(p, () => { form(oval(0, h * 1.02, w * .66, h * .5), C.tongue, C.tongueD, null, 6); fill(box(-20, 2, 40, 17, 6), C.white); });
  } else if (kind === 'small') { const p = oval(0, 20, 15, 18); fill(p, C.mouth); inside(p, () => fill(oval(0, 33, 14, 10), C.tongue)); }
  else if (kind === 'worry') line([[-34, 24], [-14, 10], [6, 22], [30, 10]], 10, C.coco);
  else line([[-42, -2], [-24, 17], [0, 4], [24, 17], [42, -2]], 10, C.coco);
}

function head({ x = 500, y = 400, tilt = 0, eyes = 'open', left, right, look, mouth: m = 'smile', headset = true, brow = 0, yaw = 0, glasses = false } = {}) {
  const face = f => yaw ? at(yaw * 62, 0, 0, f, 1 - Math.abs(yaw) * .1, 1) : f();
  at(x, y, tilt, () => {
    // Ears
    for (const s of [-1, 1]) at(s * 186 - yaw * 26, -170, s * .5, () => {
      const p = outline([[0, -112], [64, -66], [80, 22], [0, 66], [-80, 22], [-64, -66]]);
      form(p, C.cream, C.creamD, null, 13);
      form(outline([[0, -68], [38, -36], [47, 24], [0, 56], [-47, 24], [-38, -36]]), C.coco, C.cocoD, null, 9);
      line([[-14, 34], [-4, -12]], 7, C.cocoL); line([[12, 34], [8, -4]], 7, C.cocoL);
    });
    const skull = mirror([[0, -198], [124, -180], [214, -92], [240, 14], [284, 62, 1], [244, 78], [262, 126, 1], [204, 128], [204, 166, 1], [132, 176], [0, 196]]);
    form(skull, C.rust, C.rustD, C.rustL, 20);
    inside(skull, () => {
      // Forehead tuft
      for (const [dx, a] of [[-26, -.25], [0, 0], [28, .28]]) at(dx, -196, a, () => fill(outline([[-15, -6], [0, 52, 1], [15, -6]]), C.rustL));
      face(() => {
      // Cheek fur and brow patches
      for (const s of [-1, 1]) {
        g.save(); g.scale(s, 1);
        form(outline([[132, 40], [196, 22], [250, 50], [300, 60], [270, 140], [206, 190], [124, 190], [104, 120]]), C.cream, C.creamD, null, 12);
        form(outline([[52, -92 - brow], [104, -112 - brow], [150, -78 - brow * .4], [138, -56], [92, -70], [58, -62]]), C.cream, C.creamD, null, 7);
        // Tear mark, the red panda's own
        form(outline([[62, 40], [122, 44], [142, 96], [130, 170], [96, 196], [84, 120]]), C.rustD, '#93340f', null, 9);
        g.restore();
      }
      const muzzle = mirror([[0, 18], [52, 30], [102, 78], [98, 140], [58, 190], [0, 206]]);
      form(muzzle, C.cream, C.creamD, null, 11);
      g.globalAlpha = .55; for (const s of [-1, 1]) fill(oval(s * 176, 104, 34, 21, s * -.15), C.blush); g.globalAlpha = 1;
      });
    });
    face(() => {
    eye(-1, left ?? eyes, look); eye(1, right ?? eyes, look);
    // Nose
    const nose = mirror([[0, 46], [34, 48], [40, 66], [18, 88], [0, 94]]);
    form(nose, C.ink, '#0d0503', null, 5); fill(oval(-11, 58, 11, 6, -.2), '#8a6a60');
    line([[0, 92], [0, 106]], 9, C.coco);
    at(0, 108, 0, () => mouth(m));
    if (glasses) { for (const s of [-1, 1]) { g.lineWidth = 13; g.strokeStyle = C.gear; g.stroke(oval(s * 92, 10, 68, 66)); } line([[-26, 0], [0, -8], [26, 0]], 12, C.gear); }
    });
    if (headset && yaw) turned(yaw); else if (headset) {
      line([[-236, -10], [-214, -118], [-120, -188], [0, -206], [120, -188], [214, -118], [236, -10]], 42, C.gearD);
      line([[-237, -14], [-216, -123], [-121, -194], [0, -212], [120, -194], [213, -123], [234, -14]], 29, C.gear);
      line([[-206, -128], [-118, -196], [-24, -214]], 7, C.gearL);
      form(outline([[-74, -222], [0, -234], [74, -222], [70, -188], [0, -198], [-70, -188]]), C.pad, C.gearD, C.gearL, 6);
      for (const s of [-1, 1]) at(s * 238, 14, s * .06, () => {
        form(box(-36, -68, 72, 136, 32), C.pad, C.gearD, null, 10);
        at(s * 16, 0, 0, () => { form(box(-30, -56, 60, 112, 27), C.gear, C.gearD, C.gearL, 9); fill(oval(0, 0, 17), C.mintD); fill(oval(-2, -2, 13), C.mint); fill(oval(-6, -6, 4), '#d9fff5'); });
      });
      line([[-238, 74], [-226, 128], [-176, 158], [-122, 158]], 15, C.gearD); line([[-240, 72], [-228, 125], [-178, 154], [-124, 155]], 8, C.gearL);
      form(box(-132, 138, 52, 36, 17), C.gear, C.gearD, C.gearL, 6);
    }
  });
}

/** The headset on a turned head: the near cup comes forward, the far one goes behind the cheek. */
function turned(yaw) {
  const d = Math.sign(yaw), k = Math.abs(yaw), near = -d, nx = near * 238 + yaw * 74, fx = d * 236 + yaw * 6;
  const top = yaw * 16, band = [[near * 236 + yaw * 72, -20], [near * 206 + yaw * 50, -122], [near * 112 + top, -190], [top, -208], [d * 122 + top * .6, -188], [d * 212, -118], [fx, -30]];
  line(band, 42, C.gearD); line(band.map(([x, y]) => [x - 1, y - 5]), 29, C.gear);
  form(outline([[-74 + top, -222], [top, -234], [74 + top, -222], [70 + top, -188], [top, -198], [-70 + top, -188]]), C.pad, C.gearD, C.gearL, 6);
  form(box(fx - 14, -44, 30, 112, 14), C.gear, C.gearD, null, 6);
  at(nx, 16, near * .04, () => {
    form(box(-46, -76, 92, 152, 42), C.pad, C.gearD, null, 10); form(box(-37, -65, 74, 130, 35), C.gear, C.gearD, C.gearL, 9);
    fill(oval(0, 0, 21), C.mintD); fill(oval(-2, -2, 16), C.mint); fill(oval(-7, -7, 5), '#d9fff5');
  });
  const mic = [[nx, 84], [nx + d * 14, 136], [nx + d * 66, 164], [near * 118 + yaw * 66, 162]];
  line(mic, 15, C.gearD); line(mic.map(([x, y]) => [x - 2, y - 3]), 8, C.gearL);
  form(box(near * 106 + yaw * 66 - 26, 143, 52, 36, 17), C.gear, C.gearD, C.gearL, 6);
}

// ---- props ----
function phone(x, y, a, s = 1, screen) {
  at(x, y, a, () => {
    form(box(-74, -132, 148, 264, 26), C.gear, C.gearD, C.gearL, 8);
    const p = box(-61, -118, 122, 236, 15); fill(p, '#101319');
    inside(p, () => screen?.());
  }, s);
}
function lens() {   // back of a phone
  form(box(-58, -116, 62, 62, 18), C.pad, C.gearD, null, 5);
  for (const [dx, dy] of [[-41, -99], [-14, -72]]) { fill(oval(dx, dy, 13), '#0a0b0e'); fill(oval(dx, dy, 8), '#31507a'); fill(oval(dx - 3, dy - 3, 3), '#cfe6ff'); }
  fill(oval(-14, -99, 5), C.gold);
}
function tripod(x, y, s = 1) {
  at(x, y, 0, () => {
    line([[0, -190], [-96, 210]], 24, C.gearD, 'round'); line([[0, -190], [100, 210]], 24, C.gearD); line([[0, -190], [6, 224]], 26, C.gear);
    line([[-6, -180], [-92, 176]], 6, C.gearL); line([[4, -150], [12, 180]], 6, C.gearL);
    form(box(-26, -220, 52, 66, 14), C.gear, C.gearD, C.gearL, 6);
    form(box(-40, -92, 80, 22, 11), C.pad, C.gearD, null, 4);
    for (const [dx, dy] of [[-97, 212], [101, 212], [6, 226]]) form(box(dx - 19, dy - 10, 38, 20, 10), C.pad, C.gearD, null, 4);
  }, s);
}
const spark = (x, y, r, c) => { const p = new Path2D(); for (let i = 0; i < 8; i++) { const a = i * Math.PI / 4, q = i % 2 ? r * .34 : r; p[i ? 'lineTo' : 'moveTo'](x + Math.cos(a) * q, y + Math.sin(a) * q); } p.closePath(); g.lineJoin = 'round'; g.lineWidth = r * .22; g.strokeStyle = c; g.stroke(p); fill(p, c); };
const ground = (x, y, w) => { g.globalAlpha = .13; fill(oval(x, y, w, w * .1), C.ink); g.globalAlpha = 1; };
const sleeve = (pts, w = 74) => limb(pts, w, C.coco, C.cocoD, C.cocoL);

const tailL = () => bushy([[420, 850], [294, 868], [200, 816], [156, 724], [160, 622], [198, 548]], [40, 60, 72, 74, 64, 40]);
const tailR = () => bushy([[590, 850], [716, 862], [806, 806], [848, 712], [842, 610], [804, 540]], [40, 60, 72, 74, 64, 40]);
const feet = () => { foot(420, 906, .06); foot(580, 906, -.06); };
const red = '#d63b45', green = '#1a8f46';
/** An arrow along points; the head follows the last stretch. */
function arrow(pts, w, c) {
  line(pts, w, c);
  const [x, y] = pts.at(-1), [px, py] = pts.at(-2), a = Math.atan2(y - py, x - px), r = w * 2.3;
  line([[x + Math.cos(a + 2.5) * r, y + Math.sin(a + 2.5) * r, 1], [x + Math.cos(a) * w * .3, y + Math.sin(a) * w * .3, 1], [x + Math.cos(a - 2.5) * r, y + Math.sin(a - 2.5) * r, 1]], w, c);
}
const tick = (x, y, r, c = C.mintD) => { form(oval(x, y, r), c, c, null, 4); line([[x - r * .42, y + r * .04, 1], [x - r * .1, y + r * .36, 1], [x + r * .46, y - r * .32, 1]], r * .22, C.white); };
/** Looks like a QR code, and can't be scanned. */
function code(x, y, s) {
  at(x, y, 0, () => {
    fill(box(-60, -60, 120, 120, 14), C.white);
    for (const [cx, cy] of [[-30, -30], [30, -30], [-30, 30]]) { fill(box(cx - 19, cy - 19, 38, 38, 6), C.ink); fill(box(cx - 12, cy - 12, 24, 24, 4), C.white); fill(box(cx - 6, cy - 6, 12, 12, 2), C.ink); }
    for (const [cx, cy] of [[16, 16], [32, 12], [44, 26], [22, 32], [38, 42], [12, 44], [0, -40], [0, -20], [-2, 4], [-22, 0], [-42, 2], [24, 0], [44, 0]]) fill(box(cx - 5, cy - 5, 10, 10, 2), C.ink);
  }, s);
}
function card(x, y, a, s = 1) {
  at(x, y, a, () => { form(box(-100, -140, 200, 280, 20), '#0f55e8', '#0043ce', '#5b8dff', 9); fill(box(-76, -112, 104, 20, 10), C.white); g.globalAlpha = .6; fill(box(-76, -78, 72, 13, 6), C.white); g.globalAlpha = 1; code(0, 36, 1.2); }, s);
}
function battery(x, y, level, c) { form(box(x - 34, y - 62, 68, 124, 14), '#3b414d', '#3b414d', null, 4); fill(box(x - 14, y - 74, 28, 14, 5), '#3b414d'); fill(box(x - 25, y + 53 - 106 * level, 50, 106 * level, 7), c); }
function bubble(x, y, w, h, side = -1) { form(outline([[x + side * w * .18, y + h / 2 - 8, 1], [x + side * w * .5, y + h / 2 + 52, 1], [x + side * w * .42, y + h / 2 - 16, 1]]), C.paper, C.paperD, null, 5); form(box(x - w / 2, y - h / 2, w, h, 46), C.paper, C.paperD, null, 9); g.lineWidth = 5; g.strokeStyle = C.paperD; g.stroke(box(x - w / 2, y - h / 2, w, h, 46)); }
/** The ring of the face check, `from` and `to` in degrees clockwise from the top. */
function ring(from, to) { for (let d = 0; d < 360; d += 5) { const a = (d - 90) * Math.PI / 180, on = (d - from + 720) % 360 <= to - from; line([[500 + Math.cos(a) * 426, 500 + Math.sin(a) * 426], [500 + Math.cos(a) * 474, 500 + Math.sin(a) * 474]], 13, on ? green : '#c6cfdb'); } }
function bust(o) { const c = oval(500, 500, 392); fill(c, '#dbe6f5'); inside(c, () => { fill(box(0, 760, 1000, 300, 0), '#c6d5ea'); at(500, 540, 0, () => { body({ x: 0, y: 330 }); head({ x: 0, y: 0, ...o }); }, 1.04); }); }
function thumb(x, y, a, r = 52) { at(x, y, a, () => { limb([[-r * .12, -r * .3], [-r * .2, -r * 1.35]], r * .66, C.coco, C.cocoD, C.cocoL); paw(0, 0, r, 0); for (const dy of [-.28, .1, .48]) line([[r * .3, dy * r], [r * .82, dy * r]], r * .09, C.cocoD); }); }
function bell(x, y, s) { at(x, y, .1, () => {
  fill(oval(0, 82, 22), C.goldD);
  form(outline([[0, -96], [52, -72], [66, 0], [92, 62, 1], [-92, 62, 1], [-66, 0], [-52, -72]]), C.gold, C.goldD, '#ffe39b', 10); fill(oval(0, -98, 14), C.goldD); }, s); }
/** A desk lamp standing at (x, y), its light falling to the left. */
function lamp(x, y, s = 1) { at(x, y, 0, () => {
  form(box(-92, -32, 184, 34, 17), C.gear, C.gearD, C.gearL, 6);
  line([[0, -30, 1], [74, -300, 1], [-34, -560, 1]], 26, C.gearD); line([[-3, -34, 1], [70, -300, 1], [-36, -556, 1]], 11, C.gearL); fill(oval(74, -300, 24), C.pad); fill(oval(72, -302, 10), C.gearL);
  at(-48, -584, -.62, () => {   // the shade, its open end towards Tally
    form(box(22, -26, 52, 52, 16), C.gear, C.gearD, C.gearL, 6);
    form(outline([[-84, -88, 1], [-20, -76], [30, -40], [44, 0], [30, 40], [-20, 76], [-84, 88, 1]]), C.gold, C.goldD, '#ffe39b', 10);
    fill(oval(-84, 0, 25, 88), C.goldD); fill(oval(-86, 0, 18, 76), '#fff6d6'); fill(oval(-92, 0, 17, 30), C.white);
  });
}, s); }
/** Soft light around (x, y), always behind whoever it falls on. */
function lampGlow(x, y, s) { g.save(); const c = g.createRadialGradient(x, y, 0, x, y, 240 * s); c.addColorStop(0, 'rgba(255,212,94,.5)'); c.addColorStop(1, 'rgba(255,212,94,0)'); g.fillStyle = c; g.fill(oval(x, y, 240 * s)); g.restore(); }
/** The whole desk, 1600 x 1000: a light, a phone on a stand at eye level, and a charger. */
window.paintDesk = canvas => {
  g = canvas.getContext('2d'); const k = canvas.height / 1000; g.setTransform(k, 0, 0, k, 0, 0); g.clearRect(0, 0, 1600, 1000);
  lampGlow(462, 350, 1);
  at(330, 0, 0, () => { bushy([[400, 800], [260, 800], [160, 740], [112, 650], [118, 552], [156, 480]], [40, 60, 72, 74, 64, 40]); body({ y: 636 }); head({ y: 342, tilt: .03, look: [.8, .1], mouth: 'open', brow: 4 }); });
  // Socket, plug and cable
  form(box(1462, 430, 104, 128, 20), C.paper, C.paperD, null, 6); g.lineWidth = 4; g.strokeStyle = C.paperD; g.stroke(box(1462, 430, 104, 128, 20));
  line([[1370, 386], [1412, 400], [1420, 520], [1424, 660], [1474, 690], [1514, 620], [1514, 520]], 17, C.gearD); line([[1370, 382], [1409, 397], [1416, 520], [1420, 658], [1473, 685], [1511, 618], [1511, 520]], 6, C.gearL);
  form(box(1484, 462, 60, 74, 16), C.gear, C.gearD, C.gearL, 6);
  at(1262, 590, 0, () => tripod(0, 0), .8);
  at(1262, 386, Math.PI / 2, () => { form(box(-72, -132, 144, 264, 26), C.gear, C.gearD, C.gearL, 8); lens(); }, .86);
  const wood = ['#d9b48a', '#b98d60', '#efd3b4', 9], leg = ['#b98d60', '#94693f', null, 8];
  form(box(150, 770, 1300, 58, 26), ...wood); form(box(226, 824, 46, 150, 12), ...leg); form(box(1328, 824, 46, 150, 12), ...leg);
  at(330, 0, 0, () => {
    form(outline([[320, 720, 1], [630, 720, 1], [656, 780, 1], [294, 780, 1]]), C.gear, C.gearD, C.gearL, 7);
    for (let r = 0; r < 3; r++) for (let i = 0; i < 9; i++) fill(box(332 - r * 7 + i * (31 + r * 1.6), 727 + r * 16, 24, 10, 3), i === 1 + r % 2 ? C.mint : C.gearL);
    form(oval(712, 756, 34, 26), C.gear, C.gearD, C.gearL, 6); fill(oval(712, 742, 4, 7), C.mint);
    sleeve([[404, 572], [336, 640], [374, 714]], 70); paw(382, 728, 42, -.2); sleeve([[600, 572], [694, 626], [712, 716]], 70); paw(712, 732, 42, .1);
  });
  at(0, 0, 0, () => lamp(-330, 778, .84), -1, 1);
};

const POSES = {
  wave() {
    ground(500, 936, 270);
    bushy([[590, 850], [716, 862], [806, 806], [848, 712], [842, 610], [804, 540]], [40, 60, 72, 74, 64, 40]);
    sleeve([[404, 640], [330, 700], [342, 780]]);
    body(); foot(420, 906, .06); foot(580, 906, -.06); paw(346, 790, 42, .2);
    head({ y: 392, tilt: -.07, mouth: 'open', brow: 6 });
    sleeve([[606, 640], [716, 610], [764, 510]]); paw(772, 474, 54, .3, true);
    line([[846, 420], [872, 456], [874, 500]], 11, C.gold); line([[884, 392], [916, 444], [918, 508]], 11, C.gold);
  },
  camera() {
    ground(500, 936, 270);
    bushy([[420, 850], [294, 868], [200, 816], [156, 724], [160, 622], [198, 548]], [40, 60, 72, 74, 64, 40]);
    body(); foot(420, 906, .06); foot(580, 906, -.06);
    head({ y: 388, tilt: .05, eyes: 'open', look: [.1, .75], mouth: 'open' });
    phone(500, 742, -.03, .92, lens);
    at(500, 742, -.03, () => { form(box(-68, -121, 136, 242, 24), C.gear, C.gearD, C.gearL, 8); lens(); }, .92);
    sleeve([[398, 660], [348, 730], [412, 778]], 70); paw(428, 780, 42, 1.3); sleeve([[602, 660], [652, 730], [588, 778]], 70); paw(572, 780, 42, -1.3);
    spark(690, 640, 26, C.gold); spark(738, 700, 15, C.gold);
  },
  place() {
    g.translate(78, 74); g.scale(.92, .92);
    ground(540, 936, 360);
    at(-130, 0, 0, () => {
      bushy([[420, 850], [306, 872], [218, 824], [176, 736], [180, 640], [214, 570]], [38, 56, 68, 70, 60, 38]);
      sleeve([[404, 640], [346, 716], [396, 780]]); body({ lean: .03 }); foot(420, 906, .06); foot(580, 906, -.06); paw(408, 784, 42, -.6);
      head({ y: 392, tilt: .06, look: [.95, .1], mouth: 'smile', eyes: 'open', brow: 8 });
      sleeve([[600, 650], [676, 676], [724, 646]]); paw(742, 636, 44, 1.2);
    });
    tripod(838, 712);
    at(838, 452, Math.PI / 2, () => { form(box(-72, -132, 144, 264, 26), C.gear, C.gearD, C.gearL, 8); const p = box(-59, -118, 118, 236, 15); fill(p, C.skyD); inside(p, () => { fill(box(-59, -118, 60, 236, 0), C.sky);
      at(0, 0, -Math.PI / 2, () => { head({ x: 0, y: 14, headset: true, mouth: 'open' }); }, .2); }); }, .92);
    spark(950, 340, 24, C.gold); spark(900, 296, 13, C.gold);
  },
  check() {
    ground(500, 936, 270);
    bushy([[590, 850], [716, 866], [808, 810], [850, 716], [846, 616], [812, 548]], [40, 60, 72, 74, 64, 40]);
    sleeve([[404, 640], [326, 690], [330, 776]]); body(); foot(420, 906, .06); foot(580, 906, -.06); paw(334, 788, 42, .2);
    head({ y: 392, tilt: -.05, mouth: 'smile', left: 'happy', right: 'open', brow: 10 });
    // Magnifier: what is behind it, larger
    const glass = oval(598, 392, 116);
    inside(glass, () => { fill(glass, '#eaf6ff'); at(598, 392, 0, () => head({ x: -138, y: -14, tilt: -.05, left: 'happy', right: 'open', headset: false }), 1.5); g.globalAlpha = .16; fill(glass, C.sky); g.globalAlpha = .7; line([[528, 356], [552, 316], [592, 296]], 14, C.white); g.globalAlpha = 1; });
    line([[668, 486], [736, 590]], 50, C.gearD); line([[665, 482], [732, 586]], 34, C.gold); line([[660, 484], [724, 584]], 8, '#ffe39b');
    g.lineWidth = 30; g.strokeStyle = C.gearD; g.stroke(oval(598, 392, 122)); g.lineWidth = 17; g.strokeStyle = C.goldD; g.stroke(oval(598, 392, 122)); g.lineWidth = 8; g.strokeStyle = C.gold; g.stroke(oval(596, 390, 124));
    sleeve([[606, 650], [690, 690], [732, 632]]); paw(730, 606, 46, .4);
  },
  cheer() {
    ground(500, 944, 200);
    const bits = [[180, 250, .4, C.gold], [250, 130, -.5, C.mint], [800, 210, .9, C.sky], [874, 380, .2, C.gold], [120, 440, 1.1, C.sky], [720, 96, -.3, C.blush], [896, 560, .7, C.mint], [130, 620, -.6, C.blush]];
    for (const [x, y, a, c] of bits) at(x, y, a, () => fill(box(-17, -9, 34, 18, 6), c));
    spark(330, 82, 22, C.gold); spark(860, 118, 26, C.gold);
    bushy([[590, 800], [706, 806], [796, 760], [844, 690], [858, 610], [840, 540]], [40, 58, 68, 70, 60, 38]);
    body({ y: 690, lean: .02 }); foot(400, 872, .34, true); foot(604, 868, -.34, true);
    sleeve([[404, 610], [262, 560], [176, 452]]); paw(158, 420, 54, -.45, true);
    sleeve([[600, 610], [744, 556], [828, 448]]); paw(846, 416, 54, .45, true);
    head({ y: 372, tilt: .04, eyes: 'happy', mouth: 'laugh', brow: 12 });
  },
  wait() {
    ground(500, 936, 280);
    bushy([[410, 850], [290, 870], [198, 820], [156, 730], [160, 630], [196, 556]], [40, 60, 72, 74, 64, 40]);
    body(); foot(414, 900, .1, true); foot(586, 900, -.1, true);
    head({ y: 392, tilt: .07, look: [.35, -.8], mouth: 'smile', brow: 10 });
    // Mug with steam
    g.lineWidth = 22; g.strokeStyle = C.paperD; g.stroke(oval(590, 742, 38, 34));
    form(box(424, 690, 152, 116, 26), C.paper, C.paperD, null, 11); fill(oval(500, 696, 68, 13), '#8a4b2a'); fill(outline([[500, 772, 1], [474, 748], [484, 730], [500, 742], [516, 730], [526, 748]]), C.rust);
    sleeve([[400, 650], [350, 728], [416, 762]], 70); paw(430, 760, 40, 1.2); sleeve([[600, 650], [650, 728], [584, 762]], 70); paw(572, 764, 40, -1.2);
    g.globalAlpha = .8; line([[474, 672], [462, 650], [478, 630]], 9, C.paperD); line([[520, 672], [510, 648], [526, 626]], 9, C.paperD); g.globalAlpha = 1;
    // Clock
    at(800, 300, .08, () => { form(oval(0, 0, 82), C.gold, C.goldD, '#ffe39b', 10); fill(oval(0, 0, 61), C.paper); line([[0, 0], [0, -40]], 11, C.gear); line([[0, 0], [28, 14]], 11, C.gear); fill(oval(0, 0, 9), C.gear); });
  },
  oops() {
    ground(500, 936, 270);
    bushy([[590, 850], [690, 882], [790, 870], [856, 806], [880, 720], [864, 644]], [38, 54, 64, 66, 56, 36]);
    body(); foot(420, 906, .06); foot(580, 906, -.06);
    head({ y: 398, tilt: -.04, eyes: 'sad', look: [0, .35], mouth: 'worry', brow: 16 });
    sleeve([[404, 650], [308, 664], [300, 576]], 70); paw(304, 546, 48, -.1); sleeve([[600, 650], [694, 664], [702, 576]], 70); paw(698, 546, 48, .1);
    form(outline([[748, 196, 1], [780, 250], [766, 286], [736, 288], [718, 256]]), C.sky, C.skyD, null, 7);
  },
  sleep() {
    ground(500, 868, 390);
    // Curled up on its own tail
    form(outline([[250, 640], [400, 500], [620, 480], [790, 590], [830, 740], [740, 850], [500, 868], [280, 850], [190, 750]]), C.rust, C.rustD, C.rustL, 24);
    inside(box(0, 480, 1000, 390, 0), () => { for (const [x, y, a] of [[640, 520, .5], [700, 556, .7], [748, 604, .9]]) at(x, y, a, () => fill(outline([[-15, -8], [0, 36, 1], [15, -8]]), C.rustD)); });
    foot(700, 836, -.1); foot(600, 846, .06);
    bushy([[812, 760], [760, 850], [620, 876], [470, 870], [330, 830], [236, 760]], [52, 62, 66, 66, 60, 44]);
    head({ x: 372, y: 650, tilt: -.16, eyes: 'sleep', mouth: 'smile', headset: false, brow: 4 });
    sleeve([[560, 800], [500, 836], [424, 838]], 66); paw(408, 836, 40, 1.5);
    // Headset put down
    at(852, 838, .1, () => { line([[-62, 0], [-56, -66], [0, -100], [56, -66], [62, 0]], 24, C.gearD); line([[-60, -8], [-54, -68], [0, -102], [54, -68]], 9, C.gearL); for (const s of [-1, 1]) at(s * 62, 6, 0, () => { form(box(-22, -40, 44, 80, 20), C.gear, C.gearD, C.gearL, 6); fill(oval(0, 0, 10), C.mint); }); });
    const z = (x, y, s) => at(x, y, .1, () => line([[-22, -24, 1], [22, -24, 1], [-22, 24, 1], [22, 24, 1]], 13, C.skyD), s);
    z(560, 400, .9); z(640, 316, 1.25); z(748, 220, 1.7);
  },
};
/** Poses for guides and other print. The site doesn't load these. */
const GUIDE = {
  scan() {
    ground(500, 936, 270); tailR(); body(); feet();
    head({ y: 388, tilt: .04, look: [.6, .7], mouth: 'open', brow: 8 });
    card(238, 640, -.12, .92); sleeve([[404, 645], [356, 716], [304, 716]], 70); paw(290, 712, 42, -1.4);
    phone(764, 628, .08, .98, () => { fill(box(-61, -118, 122, 236, 0), '#1d2430'); code(0, -6, .74);
      for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) line([[sx * 52, -6 + sy * 30, 1], [sx * 52, -6 + sy * 54, 1], [sx * 28, -6 + sy * 54, 1]], 7, C.mint); });
    sleeve([[600, 645], [644, 730], [692, 716]], 70); paw(706, 710, 42, 1.4);
   
  },
  laptop() {
    ground(500, 936, 330); bushy([[420, 850], [270, 872], [170, 816], [126, 724], [132, 622], [172, 548]], [40, 60, 72, 74, 64, 40]);
    body(); head({ y: 392, tilt: -.03, look: [0, .7], mouth: 'smile', brow: 6 });
    sleeve([[404, 645], [322, 700], [318, 800]]); sleeve([[600, 645], [682, 700], [686, 800]]);
    form(outline([[322, 664, 1], [678, 664, 1], [704, 884, 1], [296, 884, 1]]), '#c9d1de', '#a4aec0', C.white, 9);
    form(box(250, 880, 500, 38, 19), '#aab4c6', '#8791a5', C.white, 6);
    at(500, 772, 0, () => head({ x: 0, y: 0, mouth: 'smile' }), .2);
    paw(306, 838, 42, .3); paw(696, 838, 42, -.3);
  },
  allow() {
    at(-34, 112, 0, () => { ground(480, 936, 270); tailL(); sleeve([[404, 640], [340, 706], [386, 776]]); body(); feet(); paw(398, 784, 42, -.6);
      head({ x: 470, y: 400, tilt: .07, look: [.85, -.6], mouth: 'open', brow: 10 }); }, .88);
    bubble(800, 180, 316, 244);
    form(box(692, 114, 140, 112, 24), C.gear, C.gearD, C.gearL, 7); form(outline([[842, 154, 1], [900, 120, 1], [900, 220, 1], [842, 186, 1]]), C.gear, C.gearD, null, 5); fill(oval(762, 170, 36), C.pad); fill(oval(762, 170, 24), '#31507a'); fill(oval(753, 160, 8), '#cfe6ff');
    tick(922, 296, 52, green);
    at(-34, 112, 0, () => { sleeve([[600, 645], [736, 650], [812, 556]]); paw(826, 520, 50, .3, true); }, .88);
  },
  charge() {
    ground(500, 936, 270); tailR(); body(); feet(); head({ y: 390, tilt: -.05, look: [-.75, .6], mouth: 'open', brow: 6 });
    line([[238, 760], [240, 900], [420, 962], [700, 948], [838, 838], [800, 690]], 21, C.gearD); line([[236, 756], [237, 896], [418, 957], [698, 943], [834, 836], [796, 690]], 9, C.gearL);
    phone(236, 620, -.06, 1, () => { fill(box(-61, -118, 122, 236, 0), '#1d2430'); battery(0, 4, .78, C.mint); fill(outline([[8, -44, 1], [-24, 12, 1], [-2, 12, 1], [-8, 50, 1], [24, -8, 1], [2, -8, 1]]), C.gold); });
    sleeve([[404, 645], [350, 716], [300, 690]], 70); paw(290, 684, 42, -1.3);
    at(782, 588, .12, () => { for (const dx of [-24, 24]) form(box(dx - 9, -120, 18, 62, 5), '#c9d1de', '#8791a5', C.white, 4); form(box(-58, -68, 116, 112, 26), C.paper, C.paperD, null, 9); form(box(-24, 40, 48, 48, 12), C.paperD, '#b9c1ce', null, 5); });
    sleeve([[600, 645], [662, 716], [726, 640]], 70); paw(738, 618, 44, .7);
   
  },
  light() {
    lampGlow(700, 390, 1); ground(830, 936, 130);
    at(-44, 112, 0, () => { ground(500, 936, 270); tailL(); sleeve([[404, 640], [340, 706], [386, 776]]); body(); feet(); paw(398, 784, 42, -.6);
      head({ y: 392, tilt: .05, look: [.75, -.4], mouth: 'open', brow: 8 }); sleeve([[600, 640], [672, 706], [628, 776]]); paw(616, 784, 42, .6); }, .88);
    lamp(850, 930, 1);
  },
  browser() {
    at(-34, 58, 0, () => { ground(500, 936, 270); tailL(); sleeve([[404, 640], [340, 706], [386, 776]]); body(); feet(); paw(398, 784, 42, -.6);
      head({ x: 480, y: 402, tilt: -.05, look: [.85, .2], mouth: 'smile', brow: 8 }); }, .94);
    phone(822, 470, .06, 1.16, () => { fill(box(-61, -118, 122, 236, 0), C.white); fill(box(-61, -118, 122, 50, 0), C.paperD); fill(box(-50, -106, 100, 26, 13), C.white); fill(oval(-37, -93, 6), C.mintD); fill(box(-25, -96, 58, 6, 3), '#a4aec0');
      at(0, -4, 0, () => head({ x: 0, y: 0, mouth: 'smile' }), .17); fill(box(-44, 62, 88, 28, 9), C.gear); });
    sleeve([[536, 666], [700, 742], [806, 650]]); paw(816, 620, 48, .3);
  },
  front() { bust({ look: [0, 0], mouth: 'smile' }); ring(0, 355); },
  turn() { bust({ yaw: .95, look: [.5, 0], mouth: 'smile' }); ring(15, 165);
    for (const [i, o] of [[0, .45], [1, .75], [2, 1]]) { g.globalAlpha = o; line([[776 + i * 34, 300, 1], [806 + i * 34, 334, 1], [776 + i * 34, 368, 1]], 18, '#0043ce'); } g.globalAlpha = 1; },
  sideways() {
    ground(500, 936, 270); tailR(); body(); feet(); head({ y: 376, tilt: -.04, look: [0, .8], mouth: 'open', brow: 6 });
    at(500, 716, Math.PI / 2, () => { form(box(-84, -152, 168, 304, 28), C.gear, C.gearD, C.gearL, 8); const p = box(-70, -138, 140, 276, 17); fill(p, C.sky); inside(p, () => at(0, 0, -Math.PI / 2, () => head({ x: 0, y: 18, mouth: 'open' }), .27)); });
    sleeve([[400, 645], [326, 660], [330, 700]], 68); paw(338, 716, 42, 1.3); sleeve([[602, 645], [674, 660], [670, 700]], 68); paw(662, 716, 42, -1.3);
    arrow([[150, 310], [98, 410], [124, 520]], 20, C.skyD); arrow([[876, 520], [902, 410], [850, 310]], 20, C.skyD);
  },
  quiet() {
    at(-30, 76, 0, () => { ground(500, 936, 270); tailL(); sleeve([[404, 640], [330, 700], [342, 780]]); body(); feet(); paw(346, 790, 42, .2);
    head({ y: 392, tilt: .05, left: 'open', right: 'wink', mouth: 'small', brow: 8 });
    sleeve([[606, 650], [664, 700], [566, 636]], 70); limb([[534, 606], [512, 526]], 32, C.coco, C.cocoD, C.cocoL); paw(546, 622, 44, -.3); }, 0.92);
    bell(850, 168, 1.05); line([[756, 70, 1], [948, 270, 1]], 40, C.white); line([[756, 70, 1], [948, 270, 1]], 20, red);
  },
  thumbs() {
    ground(500, 936, 270); tailL(); sleeve([[404, 640], [340, 706], [386, 776]]); body(); feet(); paw(398, 784, 42, -.6);
    head({ y: 390, tilt: .06, left: 'open', right: 'wink', mouth: 'laugh', brow: 10 });
    sleeve([[604, 645], [694, 720], [762, 660]]); thumb(782, 626, .08, 56);
  },
  game() {
    g.translate(20, 20); g.scale(.96, .96);
    bushy([[400, 800], [260, 800], [160, 740], [112, 650], [118, 552], [156, 480]], [40, 60, 72, 74, 64, 40]);
    body({ y: 636 }); head({ y: 342, tilt: -.03, look: [0, .55], mouth: 'smile', brow: -6 });
    at(858, 596, 0, () => tripod(0, 0), .78);
    at(858, 396, Math.PI / 2, () => { form(box(-72, -132, 144, 264, 26), C.gear, C.gearD, C.gearL, 8); lens(); }, .8);
    fill(oval(858, 262, 21), red); for (const [r, o] of [[46, 1], [74, .55]]) { g.globalAlpha = o; g.lineWidth = 12; g.lineCap = 'round'; g.strokeStyle = red; for (const s of [0, Math.PI]) { g.beginPath(); g.arc(858, 262, r, s - .7, s + .7); g.stroke(); } } g.globalAlpha = 1;
    form(box(40, 770, 940, 60, 26), '#d9b48a', '#b98d60', '#efd3b4', 9); form(box(96, 826, 46, 150, 12), '#b98d60', '#94693f', null, 8); form(box(878, 826, 46, 150, 12), '#b98d60', '#94693f', null, 8);
    form(outline([[300, 720, 1], [610, 720, 1], [636, 780, 1], [274, 780, 1]]), C.gear, C.gearD, C.gearL, 7);
    for (let r = 0; r < 3; r++) for (let i = 0; i < 9; i++) fill(box(312 - r * 7 + i * (31 + r * 1.6), 727 + r * 16, 24, 10, 3), i === 1 + r % 2 ? C.mint : C.gearL);
    form(oval(712, 756, 34, 26), C.gear, C.gearD, C.gearL, 6); fill(oval(712, 742, 4, 7), C.mint);
    sleeve([[404, 572], [322, 632], [354, 714]], 70); paw(362, 728, 42, -.2); sleeve([[600, 572], [694, 626], [712, 716]], 70); paw(712, 732, 42, .1);
  },
  hotspot() {
    at(-40, 58, 0, () => { ground(500, 936, 270); tailL(); sleeve([[404, 640], [340, 706], [386, 776]]); body(); feet(); paw(398, 784, 42, -.6);
    head({ x: 480, y: 402, tilt: -.05, look: [.8, -.5], mouth: 'open', brow: 8 }); }, 0.94);
    phone(836, 500, .06, .86, () => { fill(box(-61, -118, 122, 236, 0), C.skyD); fill(box(-61, -118, 62, 236, 0), C.sky); fill(oval(0, 34, 13), C.white); for (const r of [38, 66]) { g.lineWidth = 14; g.lineCap = 'round'; g.strokeStyle = C.white; g.beginPath(); g.arc(0, 34, r, -Math.PI * .78, -Math.PI * .22); g.stroke(); } });
    g.lineCap = 'round'; for (const [r, o] of [[60, 1], [102, .7], [144, .4]]) { g.globalAlpha = o; g.lineWidth = 17; g.strokeStyle = C.mintD; g.beginPath(); g.arc(844, 346, r, -Math.PI * .74, -Math.PI * .26); g.stroke(); } g.globalAlpha = 1;
    sleeve([[528, 670], [700, 730], [812, 640]]); paw(824, 612, 46, .3);
  },
  cable() {
    ground(420, 936, 250); ground(812, 936, 170);
    at(-80, 0, 0, () => { tailL(); body(); feet(); head({ y: 392, tilt: .05, look: [.6, .5], mouth: 'open', brow: 6 }); });
    line([[640, 700], [690, 640], [900, 640], [936, 760], [880, 858]], 23, C.skyD); line([[640, 696], [688, 636], [898, 636], [931, 760], [876, 856]], 9, C.sky);
    for (const [x, a] of [[706, -.14], [900, .14]]) at(x, 840, a, () => { form(box(-11, -150, 22, 160, 11), C.gear, C.gearD, C.gearL, 5); });
    form(box(664, 836, 290, 92, 26), C.paper, C.paperD, null, 10); g.lineWidth = 4; g.strokeStyle = C.paperD; g.stroke(box(664, 836, 290, 92, 26)); for (const [i, c] of [C.mint, C.mint, C.gold].entries()) fill(oval(708 + i * 36, 884, 10), c);
    at(560, 712, -.08, () => { form(box(-10, -34, 100, 68, 13), C.skyD, '#326fa8', C.sky, 7); form(box(-82, -28, 78, 56, 8), '#e8eef6', '#b9c6d6', C.white, 6); for (let i = 0; i < 4; i++) fill(box(-76, -20 + i * 11, 30, 5, 2), C.goldD); });
    sleeve([[322, 645], [330, 740], [430, 752]], 70); paw(446, 748, 42, 1.4); sleeve([[520, 645], [612, 660], [620, 706]], 70); paw(618, 726, 42, -.4);
  },
  secret() {
    ground(500, 936, 270); tailL(); body(); feet(); head({ y: 384, tilt: -.06, eyes: 'happy', mouth: 'smile', brow: 8 });
    card(500, 748, -.05, .96);
    sleeve([[398, 645], [322, 740], [430, 792]], 72); paw(452, 794, 44, 1.4); sleeve([[602, 645], [680, 720], [574, 738]], 72); paw(552, 736, 44, -1.4);
    at(736, 806, .08, () => { line([[-36, -30], [-38, -84], [0, -118], [38, -84], [36, -30]], 25, '#8791a5'); line([[-38, -34], [-40, -84], [-2, -119], [34, -88]], 9, '#d8dee8'); form(box(-70, -42, 140, 118, 24), C.gold, C.goldD, '#ffe39b', 10); fill(oval(0, 6, 15), C.goldD); fill(box(-7, 10, 14, 34, 6), C.goldD); });
  },
  parent() {
    ground(330, 936, 230); ground(748, 936, 160);
    at(-24, 78, 0, () => { bushy([[420, 850], [300, 868], [206, 816], [162, 724], [166, 622], [204, 548]], [40, 60, 72, 74, 64, 40]); sleeve([[404, 640], [340, 706], [386, 776]]); body(); feet(); paw(398, 784, 42, -.6); head({ y: 392, tilt: .06, look: [.7, .65], mouth: 'smile', headset: false, glasses: true, brow: 6 }); }, .92);
    at(450, 374, 0, () => { bushy([[590, 850], [700, 862], [780, 806], [818, 712], [812, 610], [776, 540]], [40, 60, 72, 74, 64, 40]); sleeve([[600, 640], [660, 706], [656, 780]]); body(); feet(); paw(654, 790, 42, -.2); head({ y: 392, tilt: -.06, look: [-.7, -.6], mouth: 'open', brow: 10 }); }, .6);
    sleeve([[528, 676], [588, 742], [604, 778]], 64); sleeve([[694, 762], [650, 800], [622, 796]], 46); paw(612, 794, 40, .5);
  },
  think() {
    at(-40, 74, 0, () => { ground(500, 936, 270); tailL(); body(); feet(); head({ y: 392, tilt: -.08, look: [.7, -.85], mouth: 'worry', brow: 14 });
    sleeve([[404, 650], [420, 760], [560, 760]], 70); paw(576, 758, 42, 1.4); sleeve([[602, 650], [664, 716], [596, 634]], 70); paw(580, 614, 44, -.5); }, 0.92);
    fill(oval(742, 332, 14), C.skyD); fill(oval(782, 294, 21), C.skyD);
    form(oval(852, 206, 104), C.sky, C.skyD, null, 9); line([[816, 172], [830, 146], [858, 138], [886, 156], [884, 190], [856, 212], [854, 234]], 24, C.white); fill(oval(854, 270, 15), C.white);
  },
  chat() {
    at(110, 112, 0, () => { ground(520, 936, 270); at(20, 0, 0, () => { tailR(); sleeve([[404, 640], [330, 700], [342, 780]]); body(); feet(); paw(346, 790, 42, .2);
      head({ y: 398, tilt: .05, look: [-.6, -.35], mouth: 'open', brow: 8 }); sleeve([[606, 650], [742, 640], [760, 500]]); paw(758, 470, 50, .1); }); }, 0.88);
    bubble(178, 160, 290, 190, 1); for (const [i, c] of [C.skyD, C.skyD, C.sky].entries()) fill(oval(108 + i * 70, 160, 23), c);
  },
  tired() {
    ground(500, 936, 270); bushy([[590, 850], [690, 882], [790, 870], [856, 806], [880, 720], [864, 644]], [38, 54, 64, 66, 56, 36]); sleeve([[404, 650], [336, 720], [330, 806]]); body({ squash: .97 }); feet(); paw(330, 816, 42, .1);
    head({ y: 414, tilt: -.1, eyes: 'calm', look: [.7, .6], mouth: 'worry' });
    phone(744, 616, .1, .96, () => { fill(box(-61, -118, 122, 236, 0), '#1d2430'); battery(0, 4, .16, red); });
    sleeve([[602, 655], [636, 744], [684, 716]], 70); paw(696, 708, 42, 1.3);
    form(outline([[212, 232, 1], [240, 280], [228, 312], [200, 314], [184, 286]]), C.sky, C.skyD, null, 6);
  },
  peek() {   // sits on the bottom edge of the picture
    bushy([[640, 1010], [760, 960], [838, 880], [858, 780], [826, 690]], [50, 66, 74, 68, 42]);
    head({ y: 742, tilt: -.05, look: [0, -.5], mouth: 'open', brow: 8 });
    paw(236, 962, 56, .06); paw(764, 962, 56, -.06);
  },
};
window.paint = (canvas, pose) => { g = canvas.getContext('2d'); g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, canvas.width, canvas.height); g.scale(canvas.width / 1000, canvas.height / 1000); (POSES[pose] ?? GUIDE[pose])(); };
/** The face alone, for the browser tab and the header. `back` fills the square, as a phone's home screen needs. */
window.paintIcon = (canvas, back) => {
  const s = canvas.width / 1000, k = back ? 1.36 : 1.68;
  g = canvas.getContext('2d'); g.setTransform(s, 0, 0, s, 0, 0); g.clearRect(0, 0, 1000, 1000);
  if (back) fill(box(0, 0, 1000, 1000, 0), back);
  at(500, back ? 545 : 560, 0, () => head({ x: 0, y: 0, eyes: 'open', mouth: 'smile' }), k);
};
window.poseNames = Object.keys(POSES);
window.guideNames = Object.keys(GUIDE);
