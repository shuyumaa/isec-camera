// Paints Tally, the setup mascot, on a 2D canvas. Run draw.cjs to export the poses to control/public/.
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

function head({ x = 500, y = 400, tilt = 0, eyes = 'open', left, right, look, mouth: m = 'smile', headset = true, brow = 0 } = {}) {
  at(x, y, tilt, () => {
    // Ears
    for (const s of [-1, 1]) at(s * 186, -170, s * .5, () => {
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
    eye(-1, left ?? eyes, look); eye(1, right ?? eyes, look);
    // Nose
    const nose = mirror([[0, 46], [34, 48], [40, 66], [18, 88], [0, 94]]);
    form(nose, C.ink, '#0d0503', null, 5); fill(oval(-11, 58, 11, 6, -.2), '#8a6a60');
    line([[0, 92], [0, 106]], 9, C.coco);
    at(0, 108, 0, () => mouth(m));
    if (headset) {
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
window.paint = (canvas, pose) => { g = canvas.getContext('2d'); g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, canvas.width, canvas.height); g.scale(canvas.width / 1000, canvas.height / 1000); POSES[pose](); };
/** The face alone, for the browser tab and the header. `back` fills the square, as a phone's home screen needs. */
window.paintIcon = (canvas, back) => {
  const s = canvas.width / 1000, k = back ? 1.36 : 1.68;
  g = canvas.getContext('2d'); g.setTransform(s, 0, 0, s, 0, 0); g.clearRect(0, 0, 1000, 1000);
  if (back) fill(box(0, 0, 1000, 1000, 0), back);
  at(500, back ? 545 : 560, 0, () => head({ x: 0, y: 0, eyes: 'open', mouth: 'smile' }), k);
};
window.poseNames = Object.keys(POSES);
