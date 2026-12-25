import { html, raw, type Safe } from '../html.js';
import type { Delivery } from '../db.js';

const SPRITE = raw(`<svg class="sprite" width="0" height="0" aria-hidden="true"><defs>
<symbol id="i-copy" viewBox="0 0 16 16"><path d="M5.5 5.5h8v8h-8z"/><path d="M10.5 5.5v-3h-8v8h3"/></symbol>
<symbol id="i-rotate" viewBox="0 0 16 16"><path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9"/><path d="M12.5 1.5v3h-3"/></symbol>
<symbol id="i-remove" viewBox="0 0 16 16"><path d="M2.5 4.5h11M6 4.5V2.5h4v2M4 4.5l.8 9h6.4l.8-9"/></symbol>
<symbol id="i-plus" viewBox="0 0 16 16"><path d="M8 2.5v11M2.5 8h11"/></symbol>
<symbol id="i-search" viewBox="0 0 16 16"><circle cx="7" cy="7" r="4.8"/><path d="M10.5 10.5l3.5 3.5"/></symbol>
<symbol id="i-close" viewBox="0 0 16 16"><path d="m3 3 10 10M13 3 3 13"/></symbol>
<symbol id="i-qr" viewBox="0 0 16 16"><path d="M2 2h4v4H2zM10 2h4v4h-4zM2 10h4v4H2zM10 10h1v1h-1zM14 10v2M10 14h4"/></symbol>
<symbol id="i-alert" viewBox="0 0 16 16"><path d="M7 2.8a1.1 1.1 0 0 1 2 0l5.4 9.5a1 1 0 0 1-.9 1.5h-11a1 1 0 0 1-.9-1.5zM8 6v3m0 2.3v.1"/></symbol>
</defs></svg>`);

export function layout(title: string, body: Safe, opts: { csrf?: string; scripts?: string[]; user?: string } = {}): Safe {
  return html`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><meta name="color-scheme" content="light dark"><title>${title} – ISEC Camera</title>
${opts.csrf ? html`<meta name="csrf" content="${opts.csrf}">` : ''}
<link rel="preload" href="/static/noto-400.woff2" as="font" type="font/woff2" crossorigin>
<link rel="preload" href="/static/noto-700.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/static/style.css">
${(opts.scripts ?? []).map(s => html`<script type="module" src="${s}"></script>`)}</head>
<body>${SPRITE}<header class="bar"><span class="brand"><b>ISEC</b> Camera</span>
${opts.user ? html`<form class="who" method="post" action="/logout"><input type="hidden" name="csrf" value="${opts.csrf}"><span>${opts.user}</span> <button class="btn quiet sm" type="submit">Sign out</button></form>` : ''}</header>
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

const closeButton = raw(`<button class="btn quiet close" type="button" aria-label="Close"><svg class="icon" aria-hidden="true"><use href="#i-close"/></svg></button>`);

const DELIVERY_OPTIONS: [Delivery, string, string][] = [
  ['server', 'Through the server', 'Works on every network. Players upload once.'],
  ['both', 'Direct, with server backup', 'Lowest delay. Video goes straight from the player to the PD, and the server takes over if that fails. Players upload twice or more while a live view is open.'],
  ['direct', 'Direct only', 'Video never reaches the server. HLS links and playlists stop working, and there is no picture if two networks can’t connect directly.'],
];

export function dashboardPage(o: { csrf: string; user: string }): Safe {
  return layout('Players', html`<main class="shell">
<div class="board-head"><h1>Players</h1>
<button id="delivery" class="btn ghost" disabled>Delivery</button>
<button id="access" class="btn ghost">PD access</button>
<button id="add" class="btn"><svg class="icon" aria-hidden="true"><use href="#i-plus"/></svg>Add player</button></div>
<p id="stale" role="alert" hidden></p>
<div id="tools" hidden>
<div class="filters" role="group" aria-label="Feed status">
<button data-filter="all" aria-pressed="true">All <span></span></button>
<button data-filter="attention" aria-pressed="false">Needs attention <span></span></button>
<button data-filter="offline" aria-pressed="false">Offline <span></span></button>
<button data-filter="live" aria-pressed="false">Live <span></span></button>
</div>
<div class="toolbar">
<label class="search"><svg class="icon" aria-hidden="true"><use href="#i-search"/></svg><input id="search" type="search" placeholder="Find a player" aria-label="Search players, teams or seats" autocomplete="off"></label>
<select id="station" aria-label="Station" hidden></select>
<p class="muted" id="access-help" hidden>Create PD access to copy links for OBS or vMix.</p>
<div class="copy-tools" id="copy-tools">
<select id="pd-select" aria-label="PD access for links"></select>
<select id="output" aria-label="Link type" autocomplete="off"><option value="live">Live view</option><option value="hls">HLS</option></select>
<button id="copy-all" class="btn ghost"><svg class="icon" aria-hidden="true"><use href="#i-copy"/></svg>Copy live URLs</button>
</div></div>
<div class="outputs" id="outputs" hidden>
<span id="coverage"></span><button class="btn quiet sm" id="grid-link">Copy live grid</button>
<button class="btn quiet sm" id="playlist-link">Copy playlist</button></div></div>
<table id="lineup" aria-label="Player feeds" hidden>
<thead><tr><th scope="col">Player</th><th scope="col">Status</th><th scope="col">Resolution</th><th scope="col">Frame rate</th><th scope="col">Bitrate</th><th scope="col">Live for</th><th scope="col">Links</th></tr></thead>
<tbody id="board"></tbody></table>
<div class="empty" id="empty"><h2 id="empty-title">Loading players…</h2><p id="empty-help"></p>
<button id="clear" class="btn ghost" hidden>Clear filters</button></div>
</main>
<dialog id="create" aria-labelledby="create-title">
<header><h2 id="create-title">Add player</h2>${closeButton}</header>
<form id="add-player"><label class="field">Player name<input name="name" required maxlength="48" autocomplete="off" autofocus></label>
<p class="err" role="alert"></p><button class="btn" type="submit">Create camera link</button></form>
</dialog>
<dialog id="player-link" aria-labelledby="link-title">
<header><h2 id="link-title"></h2>${closeButton}</header>
<div id="secret"></div>
<div class="manage"><button class="btn quiet" id="rotate">New link</button><button class="btn danger" id="remove">Remove player</button></div>
</dialog>
<dialog id="pd" aria-labelledby="pd-title">
<header><h2 id="pd-title">PD access</h2>${closeButton}</header>
<p class="muted">Give OBS or vMix access to the feeds you choose.</p>
<ul class="list" id="pd-list"></ul>
<form id="add-pd"><label class="field">Access name<input name="name" required maxlength="48" autocomplete="off"></label>
<label class="field">Feeds<select name="stream" id="pd-scope"><option value="">All players</option></select></label>
<label class="field">Expires<select name="hours"><option value="12">In 12 hours</option><option value="48">In 2 days</option><option value="168">In 7 days</option><option value="0">Never</option></select></label>
<p class="err" role="alert"></p><button class="btn" type="submit">Create access</button></form>
</dialog>
<dialog id="delivery-dialog" aria-labelledby="delivery-title">
<header><h2 id="delivery-title">Delivery</h2>${closeButton}</header>
<form id="delivery-form"><fieldset><legend class="sr-only">How video reaches the PD</legend>
${DELIVERY_OPTIONS.map(([value, name, help]) => html`<label class="option"><input type="radio" name="delivery" value="${value}" aria-labelledby="d-${value}" aria-describedby="d-${value}-help">
<span><strong id="d-${value}">${name}</strong><span id="d-${value}-help">${help}</span></span></label>`)}</fieldset>
<p class="muted">Direct delivery shows a player’s IP address to anyone with PD access to that player.</p>
<button class="btn" id="delivery-save" type="submit">Save delivery</button></form>
</dialog>
<dialog id="manual" aria-labelledby="manual-title">
<header><h2 id="manual-title">Copy manually</h2>${closeButton}</header>
<p class="muted">Your browser blocked copying. Select and copy the text below.</p>
<textarea readonly aria-label="Links" rows="5"></textarea>
</dialog>
<div class="toast" id="toast" role="status"></div>`, { csrf: o.csrf, user: o.user, scripts: ['/static/admin.js'] });
}

export function playerPage(): Safe {
  // Text is filled in by player.js in English or Simplified Chinese; data-t keys name the strings.
  return layout('Camera', html`<div class="player-wrap"><main class="player" id="player">
<div class="p-title"><h1 id="who">Camera</h1><span id="state" class="badge" data-state="idle" data-t="idle">Not live</span>
<button id="lang" class="btn ghost sm lang" type="button" lang="zh-CN">中文</button></div>
<div class="stage"><video id="preview" autoplay muted playsinline></video><div class="hint" id="hint"><p id="hint-text" data-t="checking" role="status">Checking your link…</p>
<button type="button" id="retry" class="btn sm" data-t="retry" hidden>Try again</button></div></div>
<div class="p-controls">
<div class="seg" id="facing" role="group" aria-labelledby="facing-l" hidden><span id="facing-l" class="seg-l" data-t="camera">Camera</span>
<button type="button" class="btn ghost" data-facing="front" aria-pressed="true" data-t="front">Front</button><button type="button" class="btn ghost" data-facing="back" aria-pressed="false" data-t="back">Back</button></div>
<label class="field" id="camera-f" hidden><span data-t="lens">Camera</span><select id="camera" disabled></select></label>
<label class="field"><span data-t="quality">Target quality</span><select id="quality" disabled><option value="hd" data-t="q-hd">1080p</option><option value="sd" data-t="q-sd">720p</option><option value="uhd" data-t="q-uhd">4K</option></select></label>

<p id="pre" class="pre" aria-live="polite"></p>
<p id="msg" class="msg" role="status" aria-live="polite"></p>
<button id="go" class="btn lg" disabled data-t="go">Go live</button>
</div>
<dl class="stats" id="stats" hidden><div><dt data-t="res">Resolution</dt><dd id="s-res">–</dd></div><div><dt data-t="fps">Frame rate</dt><dd id="s-fps">–</dd></div><div><dt data-t="br">Bitrate</dt><dd id="s-br">–</dd></div><div><dt data-t="codec">Codec</dt><dd id="s-codec">–</dd></div></dl>
</main></div>`, { scripts: ['/static/player.js'] });
}
