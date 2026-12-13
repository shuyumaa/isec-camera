import { html, raw, type Safe } from '../html.js';

const SPRITE = raw(`<svg class="sprite" width="0" height="0" aria-hidden="true"><defs>
<symbol id="i-copy" viewBox="0 0 16 16"><path d="M5.5 5.5h8v8h-8z"/><path d="M10.5 5.5v-3h-8v8h3"/></symbol>
<symbol id="i-rotate" viewBox="0 0 16 16"><path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9"/><path d="M12.5 1.5v3h-3"/></symbol>
<symbol id="i-remove" viewBox="0 0 16 16"><path d="M2.5 4.5h11M6 4.5V2.5h4v2M4 4.5l.8 9h6.4l.8-9"/></symbol>
<symbol id="i-plus" viewBox="0 0 16 16"><path d="M8 2.5v11M2.5 8h11"/></symbol>
</defs></svg>`);

export function layout(title: string, body: Safe, opts: { csrf?: string; scripts?: string[]; user?: string } = {}): Safe {
  return html`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><meta name="color-scheme" content="light dark"><title>${title} – ISEC Camera</title>
${opts.csrf ? html`<meta name="csrf" content="${opts.csrf}">` : ''}
<link rel="preload" href="/static/noto-400.woff2" as="font" type="font/woff2" crossorigin>
<link rel="preload" href="/static/noto-700.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/static/style.css">
${(opts.scripts ?? []).map(s => html`<script type="module" src="${s}"></script>`)}</head>
<body>${SPRITE}<header class="bar"><span class="brand">ISEC Camera</span>
${opts.user ? html`<form class="who" method="post" action="/logout"><input type="hidden" name="csrf" value="${opts.csrf}"><span>${opts.user}</span> <button class="btn ghost sm" type="submit">Sign out</button></form>` : ''}</header>
${body}</body></html>`;
}

export function loginPage(o: { error?: string }): Safe {
  return layout('Sign in', html`<main class="login"><form method="post" action="/login">
<h1>Sign in</h1>
${o.error ? html`<p class="err" role="alert">${o.error}</p>` : ''}
<label class="field">Username<input name="username" autocomplete="username" required maxlength="64" autofocus></label>
<label class="field">Password<input name="password" type="password" autocomplete="current-password" required maxlength="256"></label>
<label class="field">Authenticator code<input name="totp" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required></label>
<button class="btn lg" type="submit">Sign in</button></form></main>`);
}

export function dashboardPage(o: { csrf: string; user: string }): Safe {
  return layout('Players', html`<div class="page"><div class="shell">
<main>
<div class="board-head"><h1>Players</h1><p class="count" id="count"></p></div>
<p class="stale" id="stale" role="alert" hidden>Lost contact with the server. Showing the last known state; retrying.</p>
<div class="board" id="board"></div>
</main>
<aside class="rail" aria-label="Manage">
<section class="sec"><header><h2>Add player</h2><p>You get a camera link and QR code to send them.</p></header>
<form class="sec" id="add-player"><div class="row"><label class="field">Player name<input name="name" required maxlength="48" autocomplete="off" placeholder="In-game name"></label>
<button class="btn" type="submit"><svg class="icon"><use href="#i-plus"/></svg>Add</button></div>
<p class="err" id="add-err" hidden></p><div id="new-link"></div></form></section>
<section class="sec"><header><h2>PD access</h2><p>Keys that let OBS or vMix pull the HLS feeds.</p></header>
<div class="row"><label class="field">Copy HLS URLs with<select id="pd-select"></select></label>
<button class="btn ghost" type="button" id="copy-all"><svg class="icon"><use href="#i-copy"/></svg>Copy all HLS URLs</button></div>
<ul class="list" id="pd-list"></ul>
<form id="add-pd" class="row"><label class="field">Name<input name="name" required maxlength="48" autocomplete="off" placeholder="e.g. PD main"></label>
<label class="field">Covers<select name="stream" id="pd-scope"><option value="">All players</option></select></label>
<label class="field">Expires<select name="hours"><option value="0">Never</option><option value="12">In 12 hours</option><option value="48">In 2 days</option><option value="168">In 7 days</option></select></label>
<button class="btn ghost" type="submit"><svg class="icon"><use href="#i-plus"/></svg>New access</button></form>
<p class="err" id="pd-err" hidden></p></section>
</aside></div></div>
<div class="toast" id="toast" role="status" aria-live="polite"></div>`, { csrf: o.csrf, user: o.user, scripts: ['/static/admin.js'] });
}

export function playerPage(): Safe {
  // Text is filled in by player.js in English or Simplified Chinese; data-t keys name the strings.
  return layout('Camera', html`<div class="player-wrap"><main class="player" id="player">
<div class="p-title"><h1 id="who">Camera</h1><span id="state" class="badge" data-state="idle" data-t="idle">Not live</span>
<button id="lang" class="btn ghost sm lang" type="button" lang="zh-CN">中文</button></div>
<div class="stage"><video id="preview" autoplay muted playsinline></video><p id="hint" class="hint" data-t="checking">Checking your link…</p></div>
<div class="p-controls">
<div class="seg" id="facing" role="group" aria-labelledby="facing-l" hidden><span id="facing-l" class="seg-l" data-t="camera">Camera</span>
<button type="button" class="btn ghost" data-facing="front" aria-pressed="true" data-t="front">Front</button><button type="button" class="btn ghost" data-facing="back" aria-pressed="false" data-t="back">Back</button></div>
<label class="field" id="camera-f"><span data-t="lens">Camera</span><select id="camera" disabled></select></label>
<label class="field"><span data-t="quality">Quality</span><select id="quality"><option value="hd" data-t="q-hd">1080p, 30 fps (recommended)</option><option value="uhd" data-t="q-uhd">4K, 30 fps (needs a fast upload)</option></select></label>
<button id="go" class="btn lg" disabled data-t="go">Go live</button>
</div>
<p id="pre" class="pre" aria-live="polite"></p>
<p id="msg" class="msg" role="status" aria-live="polite"></p>
<dl class="stats" id="stats"><div><dt data-t="res">Resolution</dt><dd id="s-res">–</dd></div><div><dt data-t="fps">Frame rate</dt><dd id="s-fps">–</dd></div><div><dt data-t="br">Bitrate</dt><dd id="s-br">–</dd></div><div><dt data-t="codec">Codec</dt><dd id="s-codec">–</dd></div></dl>
</main></div>`, { scripts: ['/static/player.js'] });
}
