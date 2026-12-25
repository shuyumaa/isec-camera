import { post } from './player-core.js';
// Setup before the first match, one step at a time: welcome, camera, place it, check it's you, ready. Then the match's end.
const $ = id => document.getElementById(id);
const SIZE = 384;   // the square the server compares
const wait = ms => new Promise(r => setTimeout(r, ms));

export function createSetup({ token, device, session, mobile, video, t, lang, openCamera, hasCamera, closeCamera, goLive }) {
  const root = $('player'), panel = $('setup'), controls = document.querySelector('.p-controls'), stage = document.querySelector('.stage');
  // A finished setup is remembered for this seat and match, so a reload goes straight to the camera.
  const KEY = 'isec-cam-setup', here = `${session.seat ?? ''}|${session.match?.id ?? ''}|${session.name}`;
  let step = null, check = session.check, note = '', busy = false, watching = 0;
  const steps = () => ['welcome', 'camera', 'place', ...(check && check.state !== 'off' ? ['check'] : []), 'ready'];
  const settled = () => !check || check.state === 'off' || check.state === 'passed';
  const remembered = () => { try { return localStorage.getItem(KEY) === here; } catch { return false; } };

  const el = (tag, props, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
  const list = items => el('ul', {}, ...items.map(x => el('li', { textContent: x })));
  const button = (k, run, cls = '') => el('button', { type: 'button', className: 'btn ' + cls, textContent: t(k), onclick: run });
  const p = text => el('p', { textContent: text });
  const acts = (...b) => el('div', { className: 'acts' }, ...b);

  function go(next) { step = next; note = ''; render(true); }
  function cue(text) { $('cue').hidden = !text; $('cue').textContent = text ?? ''; }

  /** Which picture of Tally, what the step says, and what can be done. */
  function view() {
    switch (step) {
      case 'welcome': {
        const m = session.match, zh = lang() !== 'en';
        const time = m && new Date(m.start).toLocaleString(zh ? 'zh-CN' : 'en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
        return ['wave', t('su-hi', session.name), m ? p(t('su-match', `${m.a.name} ${zh ? '对' : 'vs'} ${m.b.name}`, time)) : '', p(t('su-need')), list(t('su-needs')), acts(button('su-start', () => { go('camera'); openCamera(); }))];
      }
      case 'camera': return ['camera', t('su-cam'), p(t('su-cam-p'))];
      case 'place': return ['place', t('su-place'), list(t('su-place-l', mobile)), acts(button('su-place-go', () => go(settled() ? 'ready' : 'check')))];
      case 'check': return checkView();
      case 'ready': return ['cheer', t('su-ready'), p(t('su-ready-p')), acts(button('su-ready-go', () => { leave(); goLive(); }), button('su-view', leave, 'secondary'))];
      case 'over': return ['sleep', t('su-over'), p(t('su-over-p')), acts(button('su-back', () => location.reload(), 'secondary'))];
    }
  }
  function checkView() {
    if (check.state === 'review') return ['wait', t('su-wait'), p(t('su-wait-p'))];
    if (check.state === 'refused') return ['oops', t('su-refused'), p(t('su-refused-p'))];
    if (busy) return ['check', t('su-check'), p(t('su-working'))];
    const ask = button('su-ask', () => send(() => post('/api/player/check/ask', { token, device })), 'secondary');
    if (note) return ['oops', t('su-oops'), p(note()), acts(button('su-again', shoot), ask)];
    const parent = el('input', { type: 'checkbox' }), agree = button('su-agree', shoot);
    const ask14 = check.under14 !== false;
    if (ask14) { agree.disabled = true; parent.onchange = () => { agree.disabled = !parent.checked; }; }
    return ['check', t('su-check'), p(t(check.mode === 'manual' ? 'su-manual' : 'su-auto')), ask14 ? el('label', { className: 'consent' }, parent, t(check.under14 ? 'su-parent' : 'su-age')) : '', acts(agree, ask)];
  }

  function render(moved) {
    if (!step) return;
    const [picture, title, ...body] = view(), all = steps(), solo = ['welcome', 'ready', 'over'].includes(step);
    root.dataset.step = step;
    root.classList.toggle('solo', solo);
    panel.hidden = false; stage.hidden = solo; controls.hidden = step !== 'place';
    $('guide').hidden = step !== 'place' && step !== 'check';
    $('state').hidden = true;
    $('su-bar').hidden = step === 'over';
    // The bar is one part per step; its label says the same in words.
    $('su-bar').replaceChildren(...all.slice(1).map((_, i) => { const x = document.createElement('i'); x.toggleAttribute('data-on', all.indexOf(step) > i); return x; }));
    $('su-bar').setAttribute('aria-label', t('step', all.indexOf(step) + 1, all.length));
    const src = `/static/tally-${picture}.webp`;
    if (!$('su-img').src.endsWith(src)) $('su-img').src = src;
    $('su-h').textContent = title;
    $('su-body').replaceChildren(...body.filter(Boolean));
    if (moved) { $('su-h').focus({ preventScroll: true }); scrollTo({ top: 0 }); }
    if (step === 'check' && check.state === 'review') follow();
  }
  function leave() {
    try { localStorage.setItem(KEY, here); } catch { /* asked again after a reload */ }
    step = null; watching++;
    delete root.dataset.step;
    root.classList.remove('solo');
    panel.hidden = $('guide').hidden = true; stage.hidden = controls.hidden = $('state').hidden = false;
    cue();
  }

  // ---- the check ----
  function shot(context) {
    const s = Math.min(video.videoWidth, video.videoHeight);
    context.drawImage(video, (video.videoWidth - s) / 2, (video.videoHeight - s) / 2, s, s, 0, 0, SIZE, SIZE);
    const rgba = context.getImageData(0, 0, SIZE, SIZE).data, rgb = new Uint8Array(SIZE * SIZE * 3);
    for (let i = 0, j = 0; i < rgba.length; i += 4) { rgb[j++] = rgba[i]; rgb[j++] = rgba[i + 1]; rgb[j++] = rgba[i + 2]; }
    return rgb;
  }
  async function countdown(k) { for (let n = 3; n; n--) { cue(`${t(k)}  ${n}`); await wait(900); } }

  function shoot() {
    return send(async () => {
      const begun = await post('/api/player/check/begin', { token, device });
      if (!begun.ok) return begun;
      const canvas = Object.assign(document.createElement('canvas'), { width: SIZE, height: SIZE }), context = canvas.getContext('2d', { willReadFrequently: true });
      await countdown('su-front');
      const front = shot(context), both = new Uint8Array(front.length * 2);
      both.set(front);
      if (check.mode === 'manual') both.set(front, front.length);   // one picture is enough for a person
      else { await countdown('su-' + begun.body.side); both.set(shot(context), front.length); }
      cue(t('su-working'));
      return post('/api/player/check', null, { body: both, signal: AbortSignal.timeout(45_000), headers: { 'content-type': 'application/octet-stream', authorization: `Bearer ${token}`, 'x-device': device, 'x-check': begun.body.id } });
    });
  }
  async function send(run) {
    if (busy) return;
    if (!hasCamera()) { go('camera'); openCamera(); return; }
    busy = true; render();
    const r = await run().catch(() => null);
    busy = false; cue();
    if (step !== 'check') return;
    if (!r?.ok) note = () => t('su-late');
    else {
      const { state, left, retake } = r.body;
      check = { ...check, state, left };
      note = retake ? () => t(retake === 'front' ? 'su-front-r' : 'su-' + retake) : state === 'needed' ? () => t('su-left-n', left) : '';
    }
    if (settled()) go('ready'); else render(true);
  }
  /** Asks until an admin has answered. */
  async function follow() {
    const mine = ++watching;
    while (mine === watching && step === 'check' && check.state === 'review') {
      await wait(4000);
      const r = await post('/api/player/session', { token, device }).catch(() => null);
      if (mine !== watching) return;
      if (r?.status === 404) return location.reload();
      if (r?.ok) check = r.body.check;
    }
    if (mine !== watching || step !== 'check') return;
    if (settled()) go('ready'); else { note = ''; render(true); }
  }

  return {
    render,
    /** True when a step is shown, which then opens the camera itself. */
    begin() {
      if (session.endsIn === 0) { this.over(); return true; }
      if (settled() && remembered()) return false;
      go('welcome');
      return true;
    },
    cameraReady() { if (step === 'camera') go('place'); },
    over() { closeCamera(); go('over'); },
    /** The server wants a check after all: the setting or the match has changed. */
    async recheck() {
      const r = await post('/api/player/session', { token, device }).catch(() => null);
      if (r?.ok) check = r.body.check;
      go(settled() ? 'ready' : 'check');
    },
  };
}
