// The picture an admin sends to a player: a match poster with their name, the QR code and the link. Drawn in the browser, so the
// link never leaves it.
export const W = 1080, H = 1440;
const FONT = 'Figtree, "PingFang SC", "Microsoft YaHei", "Noto Sans SC", system-ui, sans-serif';
const TEXT = {
  en: { scan: ['Scan to set up', 'your camera'], own: 'Only for you', vs: 'vs',
    time: d => `${d.toLocaleString('en-GB', { timeZone: 'Asia/Shanghai', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })} Beijing time` },
  zh: { scan: ['扫码设置', '你的摄像头'], own: '仅限本人使用', vs: '对',
    time: d => `北京时间 ${d.toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', month: 'long', day: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false })}` },
};

const load = src => new Promise(res => { const i = new Image(); i.onload = () => res(i); i.onerror = () => res(null); i.src = src; });

/** Shrinks, then cuts, so a long name never runs into the QR code. */
function fit(g, text, weight, size, width, min = size * .5) {
  let s = size;
  const set = () => { g.font = `${weight} ${s}px ${FONT}`; };
  for (set(); g.measureText(text).width > width && s > min; set()) s -= 2;
  if (g.measureText(text).width <= width) return text;
  while (text && g.measureText(text + '…').width > width) text = text.slice(0, -1);
  return text + '…';
}

/** `p`: { name, team }. `m`: the match, or null. */
export async function drawCard({ p, m, link, qr, lang }) {
  const t = TEXT[lang], canvas = document.createElement('canvas'), g = canvas.getContext('2d');
  canvas.width = W; canvas.height = H;
  const [logo, tally, code] = await Promise.all([load('/api/isec-logo'), load('/static/tally-card.webp'),
    load('data:image/svg+xml;charset=utf-8,' + encodeURIComponent(qr)), ...['500', '600'].map(w => document.fonts.load(`${w} 40px Figtree`))]);
  const left = 72, wide = W - 2 * left, foot = H - 152;
  g.fillStyle = '#0043ce'; g.fillRect(0, 0, W, H);   // ISEC's blue
  g.fillStyle = '#fff';
  if (logo) { const w = Math.min(300, logo.width * 72 / logo.height), h = w * logo.height / logo.width; g.drawImage(logo, left, 100 - h / 2, w, h); }
  else { g.font = `600 48px ${FONT}`; g.fillText('ISEC', left, 117); }
  if (m?.event) { g.textAlign = 'right'; g.fillText(fit(g, m.event, 500, 32, 560, 24), W - left, 112); g.textAlign = 'left'; }

  // The name is the headline. It takes the width it can get.
  const name = fit(g, p.name, 600, 232, wide, 60), size = parseFloat(g.font.split(' ')[1]);
  let y = 190 + size * .78;
  g.fillText(name, left - size * .04, y);
  y += 40 + size * .16;
  const line = m ? `${m.a.name} ${t.vs} ${m.b.name}` : p.team;
  if (line) { g.fillText(fit(g, line, 600, 40, wide, 28), left, y += 22); y += 52; }
  if (m) g.fillText(fit(g, t.time(new Date(m.start)), 500, 34, wide, 26), left, y);

  // Centred in the right half, standing on the foot, clear of the code.
  if (tally) g.drawImage(tally, W * .75 - 387, foot - 648, 680, 680);

  const tile = 432, ty = foot - tile - 56;
  g.fillStyle = '#fff';
  t.scan.forEach((x, i) => g.fillText(fit(g, x, 600, 46, 400, 30), left, ty - 90 + i * 56));
  g.beginPath(); g.roundRect(left, ty, tile, tile, 24); g.fill();
  if (code) g.drawImage(code, left + 16, ty + 16, tile - 32, tile - 32);

  g.fillStyle = '#001d6c'; g.fillRect(0, foot, W, H - foot);
  g.fillStyle = '#fff'; g.fillText(fit(g, t.own, 600, 30, wide), left, foot + 62);
  g.fillText(fit(g, link, 500, 26, wide, 18), left, foot + 108);
  return canvas;
}
export const toBlob = canvas => new Promise((res, rej) => canvas.toBlob(b => b ? res(b) : rej(new Error('Couldn’t make the picture.')), 'image/png'));

export const fileName = p => `ISEC camera ${p.seat ? p.seat + ' ' : ''}${p.name}`.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_') + '.png';
export function save(blob, name) {
  const a = document.createElement('a'), url = URL.createObjectURL(blob);
  a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

// ---- several cards as one .zip (stored, because PNG is compressed already) ----
const TABLE = Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
export const crc32 = bytes => { let c = ~0; for (const b of bytes) c = TABLE[(c ^ b) & 255] ^ (c >>> 8); return ~c >>> 0; };
export function zip(files) {
  const out = [], central = [], text = new TextEncoder();
  let at = 0;
  for (const { name, bytes } of files) {
    const n = text.encode(name), crc = crc32(bytes);
    const head = (sig, extra) => { const v = new DataView(new ArrayBuffer(extra ? 46 : 30)); let o = 0; const u16 = x => { v.setUint16(o, x, true); o += 2; }, u32 = x => { v.setUint32(o, x, true); o += 4; };
      u32(sig); if (extra) u16(20); u16(20); u16(0x800); u16(0); u16(0); u16(0x21); u32(crc); u32(bytes.length); u32(bytes.length); u16(n.length); u16(0);
      if (extra) { u16(0); u16(0); u16(0); u32(0); u32(at); }
      return new Uint8Array(v.buffer); };
    central.push(head(0x02014b50, true), n);
    const local = head(0x04034b50, false);
    out.push(local, n, bytes); at += local.length + n.length + bytes.length;
  }
  const size = central.reduce((s, c) => s + c.length, 0), end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true); end.setUint32(12, size, true); end.setUint32(16, at, true);
  return new Blob([...out, ...central, new Uint8Array(end.buffer)], { type: 'application/zip' });
}
