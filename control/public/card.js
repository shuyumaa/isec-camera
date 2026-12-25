// The picture an admin sends to a player: who it is for, the match, the QR code and the link. Drawn in the browser, so the
// link never leaves it.
export const W = 1080, H = 1440;
const FONT = 'Figtree, "PingFang SC", "Microsoft YaHei", "Noto Sans SC", system-ui, sans-serif';
const TEXT = {
  en: { title: 'Your match camera', steps: ['Scan with your phone’s camera', 'Allow the camera and follow Tally', 'About 2 minutes, before you warm up'], or: 'Or open this link', own: 'Only for you. Don’t share it.',
    vs: 'vs', time: d => `${d.toLocaleString('en-GB', { timeZone: 'Asia/Shanghai', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })} Beijing time` },
  zh: { title: '你的比赛摄像头', steps: ['用手机相机扫描二维码', '允许使用摄像头，跟着 Tally 操作', '约 2 分钟，请在热身前完成'], or: '或打开此链接', own: '仅限本人使用，请勿转发。',
    vs: '对', time: d => `北京时间 ${d.toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', month: 'long', day: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false })}` },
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

/** `p`: { id, name, team, photo }. `m`: the match, or null. */
export async function drawCard({ p, m, link, qr, lang }) {
  const t = TEXT[lang], canvas = document.createElement('canvas'), g = canvas.getContext('2d');
  canvas.width = W; canvas.height = H;
  const [photo, logo, tally, code] = await Promise.all([p.photo ? load(`/api/players/${p.id}/photo`) : null, load('/api/isec-logo'), load(p.photo ? '/static/tally-wave.webp' : '/static/tally-camera.webp'),
    load('data:image/svg+xml;charset=utf-8,' + encodeURIComponent(qr)), ...['500', '600'].map(w => document.fonts.load(`${w} 40px Figtree`))]);
  g.textBaseline = 'alphabetic'; g.fillStyle = '#111'; g.fillRect(0, 0, W, H);
  // Top band
  g.fillStyle = '#fff';
  if (logo) { const w = Math.min(300, logo.width * 60 / logo.height), hh = w * logo.height / logo.width; g.drawImage(logo, 64, 66 - hh / 2, w, hh); }
  else { g.font = `600 44px ${FONT}`; g.fillText('ISEC', 64, 82); }
  g.textAlign = 'right';
  if (m?.event) g.fillText(fit(g, m.event, 500, 30, 600, 24), W - 64, 77);
  g.textAlign = 'left';
  // Picture: the player on the left, Tally beside them. Without a photo Tally has the whole width.
  const y0 = 132, y1 = 812, size = y1 - y0;
  if (photo) {
    const s = Math.min(photo.width, photo.height);
    g.drawImage(photo, (photo.width - s) / 2, 0, s, s, 0, y0, size, size);
    if (tally) g.drawImage(tally, size + 12, y1 - 366, 376, 376);
  } else if (tally) g.drawImage(tally, (W - 640) / 2, y1 - 620, 640, 640);
  // Panel
  g.fillStyle = '#fff'; g.fillRect(0, y1, W, H - y1);
  const left = 64, q = 424, qx = W - 64 - q, qy = y1 + 56, width = qx - left - 48;
  if (code) g.drawImage(code, qx, qy, q, q);
  g.fillStyle = '#000';
  let y = y1 + 116;
  g.fillText(fit(g, p.name, 600, 84, width), left, y);
  g.fillStyle = '#474747';
  y += 54; g.fillText(fit(g, m ? `${m.a.name} ${t.vs} ${m.b.name}` : p.team || t.title, 500, 30, width, 24), left, y);
  if (m) { y += 44; g.fillText(fit(g, t.time(new Date(m.start)), 500, 28, width, 22), left, y); }
  y = Math.max(y + 76, y1 + 300);
  t.steps.forEach((s, i) => {
    g.fillStyle = '#111'; g.beginPath(); g.arc(left + 20, y - 10, 20, 0, 7); g.fill();
    g.fillStyle = '#fff'; g.font = `600 24px ${FONT}`; g.textAlign = 'center'; g.fillText(String(i + 1), left + 20, y - 1);
    g.textAlign = 'left'; g.fillStyle = '#000'; g.fillText(fit(g, s, 500, 26, width - 56, 20), left + 56, y);
    y += 64;
  });
  g.fillStyle = '#474747'; g.fillText(fit(g, t.or, 500, 24, 500), left, H - 88);
  g.textAlign = 'right'; g.fillText(fit(g, t.own, 500, 24, 460), W - 64, H - 88); g.textAlign = 'left';
  g.fillStyle = '#000'; g.fillText(fit(g, link, 500, 26, W - 128, 18), left, H - 46);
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
