import { post, virtualCamera, zone } from './player-core.js';
import { lightAdvice } from './light.js';
import { CONSENT } from './player-i18n.js';
// Setup before the first match, one step at a time: check it's you, welcome, place the camera, ready. Then the match's end.
/** @type {(id: string) => any} */
const $ = id => document.getElementById(id);
const SIZE = 384;   // the square the server compares
const wait = ms => new Promise(r => setTimeout(r, ms));

export function createSetup({ token, device, session, mobile, video, t, openCamera, hasCamera, closeCamera, micProblem, goLive }) {
  const root = $('player'), panel = $('setup'), controls = document.querySelector('.p-controls'), stage = document.querySelector('.stage');
  // A finished setup is remembered for this seat and match, so a reload goes straight to the camera.
  const KEY = 'isec-cam-setup', here = `${session.seat ?? ''}|${session.match?.id ?? ''}|${session.name}`;
  // `then`: what opening the camera is for. `after`: where a pass leads, which is straight back for someone who was set up already.
  let from = null;   // where a VPN seems to be
  let zh = null;   // the words that ask for consent, once somebody wants them in Chinese
  let step = null, check = session.check, note = null, busy = false, watching = 0, then = null, after = 'welcome';
  const checked = () => check && check.state !== 'off';
  const steps = () => checked() ? ['check', 'welcome', 'place', 'ready'] : ['welcome', 'camera', 'place', 'ready'];
  const settled = () => !check || check.state === 'off' || check.state === 'passed';
  const remembered = () => { try { return localStorage.getItem(KEY) === here; } catch { return false; } };

  const el = (tag, props, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
  const list = items => el('ul', {}, ...items.map(x => el('li', { textContent: x })));
  const button = (k, run, cls = '') => el('button', { type: 'button', className: 'btn ' + cls, textContent: t(k), onclick: run });
  const p = text => el('p', { textContent: text });
  const acts = (...b) => el('div', { className: 'acts' }, ...b);

  function go(next) { step = next; note = null; cue(); if (next === 'ready') tryOut(); render(true); if (step === 'place') watchLight(); else screenLight(false); }
  function open(next) { then = next; go('camera'); openCamera(); }
  /** After a pass. Some of what follows needs the camera, which is closed while an admin decides. */
  function onward() { if (after === 'welcome' || hasCamera()) go(after); else open(() => go(after)); }
  /** What to do, over the picture. `phase` is what the ring around the face shows meanwhile. */
  function cue(text, phase = '') { $('cue').hidden = !text; $('cue').textContent = text ?? ''; $('guide').dataset.phase = phase; }

  /** Which picture of Tally, what the step says, and what can be done. */
  function view() {
    switch (step) {
      case 'welcome': {
        const m = session.match;
        const time = m && new Date(m.start).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
        return ['wave', t('su-hi', session.name), m ? p(t('su-match', `${m.a.name} vs ${m.b.name}`, time)) : '', p(t('su-need')), list(t('su-needs')), acts(button('su-start', () => hasCamera() ? go('place') : open(() => go('place'))))];
      }
      case 'camera': return ['camera', t('su-cam'), p(t('su-cam-p'))];
      case 'place': return ['place', t('su-place'), list(t('su-place-l', mobile)), micProblem() ? p(t(micProblem())) : '', acts(button('su-place-go', () => go('ready')))];
      case 'check': return checkView();
      case 'ready': return [tried?.pose ?? 'cheer', tried?.title ?? t('su-ready'), tried?.advice?.length > 1 ? list(tried.advice) : tried?.advice ? p(tried.advice[0]) : '', check?.state === 'passed' && !tried ? el('p', { className: 'done', textContent: t('su-passed') }) : '', p(t('su-ready-p')),
        acts(...[button('su-ready-go', () => { leave(); goLive(); }), tried?.advice && button('test-again', tryOut, 'secondary'), button('su-view', leave, 'secondary')].filter(Boolean))];
      case 'vpn': return ['oops', t('su-vpn'), from ? p(t('su-vpn-at', new Intl.DisplayNames(['en'], { type: 'region' }).of(from))) : '', /iP(hone|ad|od)|Macintosh/.test(navigator.userAgent) ? p(t('su-vpn-p')) : '', p(t('su-vpn-no'))];
      case 'over': return ['sleep', t('su-over'), p(t('su-over-p')), acts(button('su-back', () => location.reload(), 'secondary'))];
    }
  }
  function checkView() {
    if (check.state === 'review') return ['wait', t('su-wait'), p(t('su-wait-p'))];
    if (check.state === 'taken') return ['oops', t('su-taken'), p(t('su-taken-p'))];
    if (check.state === 'refused') return ['oops', t('su-refused'), p(t('su-refused-p'))];
    if (busy) return ['check', t('su-check'), hasCamera() ? '' : p(t('su-working'))]   /* or else the picture says it */;
    // Without face recognition a person looks at the same two pictures. Where that's all there is, one button does.
    const ask = check.mode === 'manual' ? '' : button('su-ask', () => shoot({ admin: true }), 'secondary');
    if (note) return ['oops', t('su-oops'), p(note()), acts(...[button('su-again', () => shoot()), ask].filter(Boolean))];
    const say = (k, ...a) => !zh ? t(k, ...a) : zh[k](...a);
    if (ask) ask.textContent = say('su-ask');
    const other = button(zh ? 'su-en' : 'su-zh', async () => { zh = zh ? null : (await import('./consent-zh.js')).ZH; render(); $('su-body').querySelector('button').focus(); }, 'ghost');
    other.lang = zh ? 'en' : 'zh-Hans';
    const parent = el('input', { type: 'checkbox' }), agree = Object.assign(button('su-agree', () => shoot()), { textContent: say('su-agree') }), both = [agree, ask].filter(Boolean);
    const ask14 = check.under14 !== false;
    const allow = yes => { for (const b of both) b.disabled = !yes; };
    if (ask14) { allow(false); parent.onchange = () => allow(parent.checked); }
    return ['check', say('su-first', session.name), other, el('div', { className: 'words', lang: zh ? 'zh-Hans' : 'en' }, el('p', {}, el('strong', { textContent: say('su-device') })), p(say(check.mode === 'manual' ? 'su-manual' : 'su-auto')), ask14 ? el('label', { className: 'consent' }, parent, say(check.under14 ? 'su-parent' : 'su-age')) : '', acts(...both))];
  }

  function render(moved) {
    if (!step) return;
    const still = step === 'vpn' || (step === 'check' && answering());
    if (still || step === 'welcome') closeCamera();   // on only while there's something to film
    const [picture, title, ...body] = view(), all = steps(), solo = ['welcome', 'ready', 'over', 'vpn'].includes(step) || (step === 'check' && !hasCamera());
    root.dataset.step = step;
    root.classList.toggle('solo', solo);
    root.toggleAttribute('data-still', still);
    panel.hidden = false; stage.hidden = solo; controls.hidden = step !== 'place';
    $('guide').hidden = solo || (step !== 'place' && step !== 'check');
    $('state').hidden = true;
    $('su-bar').hidden = step === 'over' || step === 'vpn';
    // The bar is one part per step; its label says the same in words.
    const at = Math.max(0, all.indexOf(step));   // opening the camera is part of the check when there is one
    $('su-bar').replaceChildren(...all.slice(1).map((_, i) => { const x = document.createElement('i'); x.toggleAttribute('data-on', at > i); return x; }));
    $('su-bar').setAttribute('aria-label', t('step', at + 1, all.length));
    const src = `/static/tally-${picture}.webp`;
    if (!$('su-img').src.endsWith(src)) $('su-img').src = src;
    $('su-h').textContent = title;  $('su-h').ariaLive = step === 'ready' ? 'polite' : 'off';   // the test changes it
    $('su-body').replaceChildren(...body.filter(Boolean));
    if (moved) { $('su-h').focus({ preventScroll: true }); scrollTo({ top: 0 }); }
    if (still && step === 'check') follow();
  }
  function leave() {
    try { localStorage.setItem(KEY, here); } catch { /* asked again after a reload */ }
    step = null; watching++;
    delete root.dataset.step;
    root.classList.remove('solo');
    panel.hidden = $('guide').hidden = true; stage.hidden = controls.hidden = $('state').hidden = false;
    cue(); screenLight(false);
  }

  // ---- a try, for the player and the admins: rehearse.js ----
  let trying = null, tried = null;
  function quiet() { trying?.abort(); trying = tried = null; }
  function tryOut() {
    quiet();
    const mine = trying = new AbortController();
    const show = x => { if (mine === trying) { tried = x; if (step === 'ready') render(); } };
    import('./rehearse.js').then(m => mine.signal.aborted || m.rehearse({ show, token, device, video, quality: $('quality').value, light, micProblem, t, ended: mine.signal })).catch(() => show(null));   // it's only a test
  }

  // ---- light ----
  // Judged here, so that a picture nobody could recognise costs neither a try nor the server's time.
  const tiny = Object.assign(document.createElement('canvas'), { width: 48, height: 48 }).getContext('2d', { willReadFrequently: true });
  function light(from = video) {
    if (!from.videoWidth) return '';
    square(tiny, 48, from);
    return lightAdvice(tiny.getImageData(0, 0, 48, 48).data, 48);
  }
  /** The whole page turns white: up close, a screen lights a face quite well. */
  function screenLight(on) { document.documentElement.toggleAttribute('data-light', on); }
  async function watchLight() {
    while (step === 'place') { const bad = light(); cue(bad && t('su-l-' + bad)); await wait(800); }
  }
  /** Waits for better light, but only so long: an odd room must not keep anyone out. */
  async function lit() {
    for (let i = 0; i < 16; i++) {
      const bad = light();
      if (!bad) return;
      if (bad !== 'bright') screenLight(true);
      cue(t('su-l-' + bad), 'light');
      await wait(500);
    }
  }

  // ---- the check ----
  function square(context, size, from = video) {
    const { videoWidth: w, videoHeight: h } = from, s = Math.min(w, h);
    context.drawImage(from, (w - s) / 2, (h - s) / 2, s, s, 0, 0, size, size);
  }
  function shot(context) {
    square(context, SIZE);
    const rgba = context.getImageData(0, 0, SIZE, SIZE).data, rgb = new Uint8Array(SIZE * SIZE * 3);
    for (let i = 0, j = 0; i < rgba.length; i += 4) { rgb[j++] = rgba[i]; rgb[j++] = rgba[i + 1]; rgb[j++] = rgba[i + 2]; }
    return rgb;
  }
  /** Counts down while the ring fills, takes the picture, and ticks it off. */
  async function picture(context, side, from = 3) {
    $('guide').style.setProperty('--sweep', `${from * 900}ms`);
    for (let n = from; n; n--) { cue(`${t('su-' + side)}  ${n}`, side); await wait(900); }
    const rgb = shot(context);
    navigator.vibrate?.(40);
    cue(t('su-got'), 'got'); await wait(700);
    return rgb;
  }

  /** `admin`: a person looks, not the server. They get both pictures too: a photo of someone can't turn its head. */
  function shoot({ first = false, admin = check.mode === 'manual' } = {}) {
    // The first time, the camera has only just opened: leave time to get into the oval.
    if (!hasCamera()) return open(() => { go('check'); shoot({ first: true, admin }); });
    return send(async () => {
      for (let i = 0; i < 50 && !video.videoWidth; i++) await wait(100);
      if (!video.videoWidth) return null;   // never send an empty picture
      const begun = await post('/api/player/check/begin', { token, device, consent: { who: check.under14 ? 'parent' : check.under14 === false ? 'self' : 'age', to: admin ? 'admin' : 'face', wording: zh ? `${CONSENT}-zh` : CONSENT }, camera: virtualCamera(video.srcObject?.getVideoTracks()[0]?.label) || undefined });
      if (!begun.ok) return begun;
      const canvas = Object.assign(document.createElement('canvas'), { width: SIZE, height: SIZE }), context = canvas.getContext('2d', { willReadFrequently: true });
      await wait(600);   // a camera needs a moment to find its exposure
      await lit();
      const shots = [await picture(context, 'front', first ? 5 : 3), await picture(context, begun.body.side)];
      cue(t('su-working'), 'work');
      return post('/api/player/check', null, { body: new Blob(shots), signal: AbortSignal.timeout(45_000), headers: { 'content-type': 'application/octet-stream', authorization: `Bearer ${token}`, 'x-device': device, 'x-check': begun.body.id, ...(admin ? { 'x-ask': '1' } : {}) } });
    });
  }
  async function send(run) {
    if (busy) return;
    busy = true; render();
    const r = await run().catch(() => null);
    if (r?.ok && r.body.state === 'passed' && step === 'check') { cue(t('su-yes'), 'yes'); await wait(1300); }
    busy = false; cue();
    if (step !== 'check') return;
    if (r?.body?.vpn) return vpn(r.body.vpn);
    if (r?.status === 412) return location.reload();   // this page asked for consent in other words than the server now needs
    if (!r?.ok) note = () => t('su-late');
    else {
      const { state, left, retake } = r.body;
      check = { ...check, state, left };
      note = retake ? () => t(retake === 'front' ? 'su-front-r' : 'su-' + retake, left) : state === 'needed' ? () => t('su-left-n', left) : null;
    }
    if (settled()) onward(); else render(true);
  }
  /** An admin has yet to answer, or may still change a no. */
  const answering = () => ['review', 'refused', 'taken'].includes(check.state);
  /** Asks until there is an answer to act on. */
  async function follow() {
    const mine = ++watching, { state } = check;
    while (mine === watching && step === 'check' && check.state === state) {
      await wait(state === 'review' ? 4000 : 10_000);
      const r = await post('/api/player/session', { token, device, zone }).catch(() => null);
      if (mine !== watching) return;
      if (r?.status === 404) return location.reload();
      if (r?.body?.vpn) return vpn(r.body.vpn);
      if (r?.ok) check = r.body.check;
    }
    if (mine !== watching || step !== 'check') return;
    if (settled()) onward(); else { note = null; render(true); }
  }

  /** Nothing goes on until it's off. The page starts again then, because the network is another one. */
  async function vpn(info) {
    const mine = ++watching;
    from = info?.country;
    closeCamera(); go('vpn');
    while (mine === watching) {
      await wait(4000);
      const r = await post('/api/player/session', { token, device, zone }).catch(() => null);
      if (mine === watching && (r?.status === 404 || (r?.ok && !r.body.vpn))) return location.reload();
      if (r?.ok && r.body.vpn.country !== from) { from = r.body.vpn.country; render(); }
    }
  }

  return {
    render, vpn, quiet,
    /** Back to the end of the setup, which tests it. */
    test: () => go('ready'),
    /** An admin is deciding: the page should be there to see the answer. */
    waiting: () => step === 'check' && check.state === 'review',
    /** True when a step is shown, which then opens the camera itself. */
    begin() {
      if (session.vpn) { vpn(session.vpn); return true; }
      if (session.endsIn === 0) { this.over(); return true; }
      if (settled() && remembered()) return false;
      go(settled() ? 'welcome' : 'check');
      return true;
    },
    cameraReady() { if (step === 'camera') then(); },
    over() { closeCamera(); go('over'); },
    /** The server wants a check after all: the setting or the match has changed. */
    async recheck() {
      const r = await post('/api/player/session', { token, device, zone }).catch(() => null);
      if (r?.body?.vpn) return vpn(r.body.vpn);
      if (r?.ok) check = r.body.check;
      after = 'ready';
      if (!settled()) closeCamera();
      go(settled() ? 'ready' : 'check');
    },
  };
}
