import { html, raw, type Safe } from '../html.js';

const SPRITE = raw(`<svg class="sprite" width="0" height="0" aria-hidden="true"><defs>
<symbol id="i-copy" viewBox="0 0 16 16"><path d="M5.5 5.5h8v8h-8z"/><path d="M10.5 5.5v-3h-8v8h3"/></symbol>
<symbol id="i-plus" viewBox="0 0 16 16"><path d="M8 2.5v11M2.5 8h11"/></symbol>
<symbol id="i-search" viewBox="0 0 16 16"><circle cx="7" cy="7" r="4.8"/><path d="M10.5 10.5l3.5 3.5"/></symbol>
<symbol id="i-close" viewBox="0 0 16 16"><path d="m3 3 10 10M13 3 3 13"/></symbol>
<symbol id="i-qr" viewBox="0 0 16 16"><path d="M2 2h4v4H2zM10 2h4v4h-4zM2 10h4v4H2zM10 10h1v1h-1zM14 10v2M10 14h4"/></symbol>
</defs></svg>`);

/** Tally in the browser tab, and on a phone's home screen. */
export const ICONS = raw('<link rel="icon" type="image/png" sizes="64x64" href="/static/tally-icon.png"><link rel="apple-touch-icon" href="/static/tally-icon-phone.png">');

export function layout(title: string, body: Safe, opts: { csrf?: string; scripts?: string[]; styles?: string[]; user?: string; at?: string } = {}): Safe {
  return html`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><meta name="color-scheme" content="light dark"><title>${title} – ISEC Camera</title>
${ICONS}
${opts.csrf ? html`<meta name="csrf" content="${opts.csrf}">` : ''}
<link rel="preload" href="/static/figtree-400.woff2" as="font" type="font/woff2" crossorigin>
<link rel="preload" href="/static/figtree-600.woff2" as="font" type="font/woff2" crossorigin>
${['style', ...(opts.styles ?? [])].map(s => html`<link rel="stylesheet" href="/static/${s}.css">`)}
${(opts.scripts ?? []).map(s => html`<script type="module" src="${s}"></script>`)}</head>
<body>${SPRITE}<header class="bar"><span class="brand"><img src="/static/tally-icon.png" alt="" width="28" height="28">ISEC Camera</span>
${opts.user ? html`<nav aria-label="Admin">${[['/', 'Players'], ['/matches', 'Matches'], ['/settings', 'Settings']].map(([href, label]) => html`<a href="${href}"${opts.at === href ? raw(' aria-current="page"') : ''}>${label}</a>`)}</nav><form class="who" method="post" action="/logout"><input type="hidden" name="csrf" value="${opts.csrf}"><span>${opts.user}</span> <button class="btn ghost" type="submit">Sign out</button></form>` : ''}</header>
${body}<footer class="foot">© ${String(new Date().getFullYear())} ISEC</footer></body></html>`;
}

/** What a visitor without a link sees. */
export function homePage(): Safe {
  return layout('Welcome', html`<main class="home"><img src="/static/tally-wave.webp" alt="" width="520" height="520">
<h1>Scan your QR code or open your camera link</h1></main>`);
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

const closeButton = raw(`<button class="btn ghost close" type="button" aria-label="Close"><svg class="icon" aria-hidden="true"><use href="#i-close"/></svg></button>`);

/** At the end of every admin page: the fallback for blocked copying, and the toast. */
const common = html`<dialog id="manual" aria-labelledby="manual-title">
<header><h2 id="manual-title">Copy by hand</h2>${closeButton}</header>
<textarea readonly aria-label="Links" rows="5"></textarea>
</dialog>
<div class="toast" id="toast" role="status"></div>`;
const codeField = html`<label class="field">Your authenticator code<input name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required></label>`;
type Signed = { csrf: string; user: string };

export function matchesPage(o: Signed): Safe {
  return layout('Matches', html`<main class="shell">
<div class="board-head"><h1>Matches</h1><button id="sync" class="btn secondary">Sync now</button></div>
<p id="synced" class="muted" role="status">Loading matches…</p>
<p id="stale" class="banner" data-kind="warn" role="alert" hidden></p>
<div class="toolbar"><div class="seg" role="group" aria-label="Show"><button data-filter="open" aria-pressed="true">Live and upcoming</button><button data-filter="completed" aria-pressed="false">Finished</button></div>
<label class="search"><svg class="icon" aria-hidden="true"><use href="#i-search"/></svg><input id="search" type="search" placeholder="Team or event" aria-label="Find a team or event" autocomplete="off"></label></div>
<div class="card"><table id="matches" aria-label="Matches" hidden><thead><tr><th scope="col">Match</th><th scope="col">Start</th><th scope="col">Status</th><th scope="col">Station</th></tr></thead><tbody id="rows"></tbody></table>
<div class="empty" id="empty"><h2 id="empty-title">Loading matches…</h2><p id="empty-help"></p></div></div>
<section class="panel" id="teams" aria-labelledby="teams-title" hidden><h2 id="teams-title">Teams</h2><div class="teams" id="team-list"></div></section>
</main>${common}`, { ...o, at: '/matches', styles: ['admin'], scripts: ['/static/matches.js'] });
}

export function settingsPage(o: Signed): Safe {
  return layout('Settings', html`<main class="shell">
<div class="board-head"><h1>Settings</h1><a class="btn secondary" href="/latency">Latency test</a></div>
<p id="stale" class="banner" data-kind="warn" role="alert" hidden></p>
<section class="setting" aria-labelledby="s-face"><div><h2 id="s-face">Player check</h2><p class="muted">For ISEC players, and anyone you add a photo of</p></div>
<div id="face" role="radiogroup" aria-labelledby="s-face">
<label class="choice"><input type="radio" name="mode" value="auto"><strong>Automatic, then an admin</strong><span>Face recognition first. You decide after three misses.</span></label>
<label class="choice"><input type="radio" name="mode" value="manual"><strong>An admin decides</strong><span>You compare the pictures. No face recognition.</span></label>
<label class="choice"><input type="radio" name="mode" value="off"><strong>Off</strong><span>Anyone with the link can go live.</span></label></div></section>
<section class="setting" aria-labelledby="s-connection"><div><h2 id="s-connection">Connection</h2></div>
<div><label class="choice"><input type="checkbox" id="hide-ips"><strong>Hide IP addresses</strong><span>Players and viewers can’t find each other’s. Video then passes through this server, still encrypted. Switching reconnects every camera.</span></label></div></section>
<section class="setting" aria-labelledby="s-admins"><div><h2 id="s-admins">Admins</h2></div>
<div><ul class="list" id="admins"></ul>
<form id="invite" class="row"><label class="field">New admin’s username<input name="username" required maxlength="32" pattern="[a-zA-Z0-9_.\\-]{2,32}" autocomplete="off"></label>${codeField}<button class="btn" type="submit">Create invite</button><p class="err" role="alert"></p></form></div></section>
<section class="setting" aria-labelledby="s-server"><div><h2 id="s-server">Server</h2><p class="muted" id="version"></p></div>
<div><p id="server-state" role="status">Loading…</p><ul class="list" id="changes" hidden></ul>
<div class="row" id="server-actions" hidden><button class="btn secondary" id="update">Update now</button><button class="btn secondary" id="restart">Restart</button><button class="btn secondary" id="logs">Show logs</button></div>
<label class="choice" id="auto-f" hidden><input type="checkbox" id="auto"><strong>Update by itself</strong><span>Waits while a camera is live or a match is within an hour.</span></label>
<pre id="log" tabindex="0" aria-label="Server logs" hidden></pre></div></section>
</main>
<dialog id="invited" aria-labelledby="invited-title"><header><h2 id="invited-title">Send this link</h2>${closeButton}</header>
<p id="invited-text"></p><div class="manage"><button class="btn" id="copy-invite">Copy invite link</button></div></dialog>
<dialog id="remove-admin" aria-labelledby="remove-title"><header><h2 id="remove-title"></h2>${closeButton}</header>
<form>${codeField}<p class="err" role="alert"></p><button class="btn destructive" type="submit">Remove admin</button></form></dialog>
${common}`, { ...o, at: '/settings', styles: ['admin'], scripts: ['/static/settings.js'] });
}

export function latencyPage(o: Signed): Safe {
  return layout('Latency test', html`<main class="shell">
<div class="board-head"><h1>Latency test</h1></div>
<p class="muted">Fill the player’s picture with the box below, then start.</p>
<form id="setup" class="row panel"><label class="field">PD access<select id="access" required></select></label><label class="field">Live player<select id="player" required></select></label><button class="btn" type="submit">Start test</button><p class="err" id="error" role="alert"></p></form>
<div class="lat"><div class="flash" id="flash"><p id="step" role="status">Not started</p></div><div><video id="video" muted playsinline autoplay></video>
<dl><div><dt>Typical delay</dt><dd id="median">–</dd></div><div><dt>Slowest 5%</dt><dd id="p95">–</dd></div><div><dt>Network round trip</dt><dd id="rtt">–</dd></div><div><dt>Flashes seen</dt><dd id="seen">–</dd></div></dl></div></div>
</main>${common}`, { ...o, styles: ['admin'], scripts: ['/static/latency.js'] });
}

export function joinPage(): Safe {
  return layout('Join', html`<main class="login"><form id="join" hidden>
<h1>Join ISEC Camera</h1><p>Your username is <strong id="name"></strong>.</p>
<input type="text" name="username" autocomplete="username" hidden>
<label class="field">Choose a password<input name="password" type="password" autocomplete="new-password" minlength="12" maxlength="256" required></label>
<p>Scan with an authenticator app, such as Google Authenticator.</p>
<img id="qr" alt="QR code for your authenticator app" width="208" height="208">
<details><summary>Can’t scan it?</summary><p><code id="key"></code></p></details>
<label class="field">6-digit code from the app<input name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required></label>
<p class="err" role="alert"></p><button class="btn lg" type="submit">Create account</button></form>
<p id="wait" role="status">Checking your invite…</p></main><div class="toast" id="toast" role="status"></div>`, { scripts: ['/static/join.js'] });
}

export function dashboardPage(o: Signed): Safe {
  return layout('Players', html`<main class="shell">
<div class="board-head"><h1>Players</h1>
<button id="access" class="btn secondary">PD access</button>
<button id="add" class="btn"><svg class="icon" aria-hidden="true"><use href="#i-plus"/></svg>Add player</button></div>
<p id="stale" class="banner" data-kind="warn" role="alert" hidden></p>
<section class="panel" id="reviews" aria-labelledby="reviews-title" hidden><h2 id="reviews-title">Is this the right person?</h2><ul class="faces" id="review-list"></ul></section>
<section class="panel" id="stations" aria-labelledby="stations-title" hidden><h2 id="stations-title">Matches</h2><ul class="list" id="station-list"></ul></section>
<div class="toolbar" id="tools" hidden>
<div class="seg" role="group" aria-label="Show">
<button data-filter="all" aria-pressed="true">All <span></span></button>
<button data-filter="live" aria-pressed="false">Live <span></span></button>
<button data-filter="offline" aria-pressed="false">Offline <span></span></button>
<button data-filter="attention" aria-pressed="false">Needs attention <span></span></button>
</div>
<label class="search"><svg class="icon" aria-hidden="true"><use href="#i-search"/></svg><input id="search" type="search" placeholder="Player, team or seat" aria-label="Find a player, team or seat" autocomplete="off"></label>
<select id="station" aria-label="Station" hidden></select>
</div>
<div class="card">
<div class="links" id="links" hidden>
<p class="muted" id="access-help">Create PD access to get view links.</p>
<label id="pd-pick">View links for <select id="pd-select"></select></label>
<button id="copy-grid" class="btn secondary">Copy grid link</button>
<button id="copy-all" class="btn secondary">Copy view links</button>
</div>
<table id="lineup" aria-label="Players" hidden>
<thead><tr><th scope="col">Player</th><th scope="col">Status</th><th scope="col">Picture</th><th scope="col">Bitrate</th><th scope="col">Views</th><th scope="col">Live for</th><th scope="col">Links</th></tr></thead>
<tbody id="board"></tbody></table>
<div class="empty" id="empty"><h2 id="empty-title">Loading players…</h2><p id="empty-help"></p>
<button id="clear" class="btn secondary" hidden>Clear filters</button></div>
</div>
</main>
<dialog id="create" aria-labelledby="create-title">
<header><h2 id="create-title">Add player</h2>${closeButton}</header>
<form id="add-player"><label class="field">Player<input name="name" list="roster" required maxlength="120" autocomplete="off" autofocus></label><datalist id="roster"></datalist>
<div id="add-photo"><label class="field">Photo for the player check<input type="file" name="photo" accept="image/*" aria-describedby="add-photo-help"></label><p class="muted" id="add-photo-help"></p></div>
<p class="err" role="alert"></p><button class="btn" type="submit">Create camera link</button></form>
</dialog>
<dialog id="player-link" aria-labelledby="link-title">
<header><h2 id="link-title"></h2>${closeButton}</header>
<div id="secret"></div>
<div class="photo"><img id="photo-img" alt="Photo used for the player check" hidden><div><p id="photo-text"></p><p class="muted" id="photo-live" hidden>A new photo stops this camera until they pass.</p>
<div class="row"><button class="btn secondary" id="photo-pick">Add photo</button><button class="btn ghost" id="photo-remove" hidden>Remove photo</button></div></div><input type="file" id="photo-file" accept="image/*" hidden></div>
<div class="manage"><button class="btn secondary" id="allow" hidden>Skip check</button><button class="btn secondary" id="recheck" hidden>Check again</button><button class="btn secondary" id="rotate">Replace link</button><button class="btn destructive" id="remove">Remove player</button></div>
</dialog>
<dialog id="pd" aria-labelledby="pd-title">
<header><h2 id="pd-title">PD access</h2>${closeButton}</header>
<p class="muted">A PD and a player can see each other’s IP address.</p>
<ul class="list" id="pd-list"></ul>
<form id="add-pd"><label class="field">Name<input name="name" required maxlength="48" autocomplete="off"></label>
<label class="field">Players<select name="stream" id="pd-scope"><option value="">All players</option></select></label>
<label class="field">Expires<select name="hours"><option value="12">In 12 hours</option><option value="48">In 2 days</option><option value="168">In 7 days</option><option value="0">Never</option></select></label>
<p class="err" role="alert"></p><button class="btn" type="submit">Create access</button></form>
</dialog>
${common}`, { ...o, at: '/', styles: ['admin'], scripts: ['/static/admin.js'] });
}

export function playerPage(): Safe {
  // player.js fills in the words again from player-i18n.js; data-t keys name them.
  return layout('Camera', html`<div class="player-wrap"><main class="player" id="player">
<div class="p-title"><h1 id="who">Camera</h1><span id="state" class="badge" data-state="idle" data-t="idle">Not live</span></div>
<div class="stage"><video id="preview" autoplay muted playsinline></video><div class="hint" id="hint"><p id="hint-text" data-t="checking" role="status">Checking your link…</p>
<button type="button" id="retry" class="btn" data-t="retry" hidden>Try again</button></div><div class="guide" id="guide" aria-hidden="true" hidden><span class="way"><i></i><i></i><i></i></span><b class="tick"></b></div><p class="cue" id="cue" role="status" hidden></p></div>
<section class="setup" id="setup" aria-labelledby="su-h" hidden><div class="progress" id="su-bar" role="img"><i></i><i></i><i></i><i></i></div>
<img class="tally" id="su-img" alt="" width="520" height="520"><h2 id="su-h" tabindex="-1"></h2><div id="su-body" class="setup"></div></section>
<div class="p-controls">
<div class="field" id="facing" role="group" aria-labelledby="facing-l" hidden><span id="facing-l" data-t="camera">Camera</span><div class="seg">
<button type="button" data-facing="front" aria-pressed="true" data-t="front">Front</button><button type="button" data-facing="back" aria-pressed="false" data-t="back">Back</button></div></div>
<label class="field" id="camera-f" hidden><span data-t="lens">Camera</span><select id="camera" disabled></select></label>
<label class="field"><span data-t="quality">Quality</span><select id="quality" disabled><option value="low" data-t="q-low">360p</option><option value="ld" data-t="q-ld" selected>480p</option><option value="sd" data-t="q-sd">720p</option></select></label>
<p id="pre" class="muted" aria-live="polite"></p>
<p id="msg" class="banner" role="status" aria-live="polite"></p>
<button id="go" class="btn lg" disabled data-t="go">Go live</button>
</div>
<dl class="stats" id="stats" hidden><div><dt data-t="res">Resolution</dt><dd id="s-res">–</dd></div><div><dt data-t="fps">Frame rate</dt><dd id="s-fps">–</dd></div><div><dt data-t="br">Bitrate</dt><dd id="s-br">–</dd></div><div><dt data-t="codec">Codec</dt><dd id="s-codec">–</dd></div></dl>
</main></div>`, { styles: ['player'], scripts: ['/static/player.js'] });
}
