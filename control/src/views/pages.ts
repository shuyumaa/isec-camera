import { html, type Safe } from '../html.js';

export function layout(title: string, body: Safe, opts: { csrf?: string; scripts?: string[]; bodyClass?: string } = {}): Safe {
  return html`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>${title} · ISEC Camera</title>
${opts.csrf ? html`<meta name="csrf" content="${opts.csrf}">` : ''}<link rel="stylesheet" href="/static/style.css">
${(opts.scripts ?? []).map(s => html`<script type="module" src="${s}"></script>`)}</head>
<body class="${opts.bodyClass ?? ''}">${body}</body></html>`;
}

export function loginPage(o: { error?: string }): Safe {
  return layout('Sign in', html`<main class="login"><form method="post" action="/login" class="card">
<h1>ISEC Camera</h1>
${o.error ? html`<p class="err" role="alert">${o.error}</p>` : ''}
<label>Username<input name="username" autocomplete="username" required maxlength="64"></label>
<label>Password<input name="password" type="password" autocomplete="current-password" required maxlength="256"></label>
<label>Authenticator code<input name="totp" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required></label>
<button type="submit">Sign in</button></form></main>`);
}

export function dashboardPage(o: { csrf: string }): Safe {
  return layout('Players', html`<main id="app"></main>`, { csrf: o.csrf, scripts: ['/static/admin.js'] });
}

export function playerPage(): Safe {
  return layout('Camera', html`<main class="player" id="player">
<header class="p-head"><span class="brand">ISEC</span><h1 id="who">Camera</h1><span id="state" class="pill" data-state="idle">Not live</span></header>
<div class="stage"><video id="preview" autoplay muted playsinline></video><p id="hint" class="hint">Checking your link…</p></div>
<section class="controls">
<label class="field">Camera<select id="camera" disabled></select></label>
<button id="go" class="primary" disabled>Go live</button>
</section>
<dl class="stats" id="stats"><div><dt>Resolution</dt><dd id="s-res">–</dd></div><div><dt>Frame rate</dt><dd id="s-fps">–</dd></div><div><dt>Bitrate</dt><dd id="s-br">–</dd></div><div><dt>Codec</dt><dd id="s-codec">–</dd></div></dl>
<p id="msg" class="msg" role="status" aria-live="polite"></p>
</main>`, { scripts: ['/static/player.js'], bodyClass: 'player-body' });
}
