import { html, raw, type Safe } from '../html.js';
import { imports } from '../static.js';

const SPRITE = raw(`<svg class="sprite" width="0" height="0" aria-hidden="true"><defs>
<symbol id="i-copy" viewBox="0 0 16 16"><path d="M5.5 5.5h8v8h-8z"/><path d="M10.5 5.5v-3h-8v8h3"/></symbol>
<symbol id="i-plus" viewBox="0 0 16 16"><path d="M8 2.5v11M2.5 8h11"/></symbol>
<symbol id="i-search" viewBox="0 0 16 16"><circle cx="7" cy="7" r="4.8"/><path d="M10.5 10.5l3.5 3.5"/></symbol>
<symbol id="i-close" viewBox="0 0 16 16"><path d="m3 3 10 10M13 3 3 13"/></symbol>
<symbol id="i-mic" viewBox="0 0 16 16"><rect x="5.75" y="1.75" width="4.5" height="7.5" rx="2.25"/><path d="M3 7.5a5 5 0 0 0 10 0M8 12.5v2"/></symbol>
<symbol id="i-mic-off" viewBox="0 0 16 16"><path d="M10.25 5.5V4a2.25 2.25 0 0 0-4.5 0v3a2.25 2.25 0 0 0 3 2.1M3 7.5a5 5 0 0 0 8 4M13 7.5a5 5 0 0 1-.4 2M8 12.5v2M2 2l12 12"/></symbol>
<symbol id="i-cam" viewBox="0 0 16 16"><rect x="1.75" y="4" width="8.5" height="8" rx="1.5"/><path d="m10.25 7 4-2.25v6.5L10.25 9"/></symbol>
<symbol id="i-cam-off" viewBox="0 0 16 16"><path d="M6.5 4h2.25a1.5 1.5 0 0 1 1.5 1.5V7l4-2.25v6.5l-2-1.1M10 11.4a1.5 1.5 0 0 1-1.25.6h-5.5a1.5 1.5 0 0 1-1.5-1.5v-5A1.5 1.5 0 0 1 3 4M2 2l12 12"/></symbol>
<symbol id="i-qr" viewBox="0 0 16 16"><path d="M2 2h4v4H2zM10 2h4v4h-4zM2 10h4v4H2zM10 10h1v1h-1zM14 10v2M10 14h4"/></symbol>
</defs></svg>`);

/** Tally in the browser tab, and on a phone's home screen. */
export const ICONS = raw('<link rel="icon" type="image/png" sizes="64x64" href="/static/tally-icon.png"><link rel="apple-touch-icon" href="/static/tally-icon-phone.png">');

const tags = new Map<string, Safe>();
/** The page's scripts, and first what they need. protect.js is on every page. */
export function scripts(files: string[] = []): Safe {
  const key = files.join(), all = ['protect.js', ...files];
  if (!tags.has(key)) tags.set(key, html`${imports(all).map(f => html`<link rel="modulepreload" href="/static/${f}">`)}${all.map(f => html`<script type="module" src="/static/${f}"></script>`)}`);
  return tags.get(key)!;
}

export function layout(title: string, body: Safe, opts: { csrf?: string; scripts?: string[]; styles?: string[]; user?: string; at?: string; stay?: boolean; me?: boolean } = {}): Safe {
  return html`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><meta name="color-scheme" content="light dark"><title>${title} – ISEC Camera</title>
${ICONS}
${opts.csrf ? html`<meta name="csrf" content="${opts.csrf}">` : ''}
<link rel="preload" href="/static/figtree-400.woff2" as="font" type="font/woff2" crossorigin>
<link rel="preload" href="/static/figtree-600.woff2" as="font" type="font/woff2" crossorigin>
${['style', ...(opts.styles ?? [])].map(s => html`<link rel="stylesheet" href="/static/${s}.css">`)}
${scripts(opts.scripts)}</head>
<body>${opts.me ? '' : SPRITE}<header class="bar"><span class="brand"><img src="/static/tally-icon.png" alt="" width="28" height="28">ISEC Camera</span>
${opts.user ? html`<nav aria-label="Admin">${[['/', 'Players'], ['/matches', 'Matches'], ['/settings', 'Settings']].map(([href, label]) => html`<a href="${href}"${opts.at === href ? raw(' aria-current="page"') : ''}>${label}</a>`)}</nav><form class="who" method="post" action="/logout"><input type="hidden" name="csrf" value="${opts.csrf}"><span>${opts.user[0]!.toUpperCase() + opts.user.slice(1)}</span> <button class="btn ghost" type="submit">Sign out</button></form>` : ''}${opts.me ? raw('<span class="who" id="me" hidden><span class="avatar"></span><span></span></span>') : ''}</header>
${body}<footer class="foot"><span class="logo" role="img" aria-label="ISEC"></span><p>© ${String(new Date().getFullYear())} International School Esports Committee. All rights reserved.</p>
${opts.stay ? '' : html`<a href="https://isec.net.cn/">ISEC home page</a>`}</footer></body></html>`;
}

/** A 6-digit code: one field, which otp.js draws as six boxes. `go` sends the form after the last digit. */
const codeBoxes = (label: string, name: string, go = false) => html`<label class="field">${label}<span class="otp"${go ? raw(' data-go') : ''}><input name="${name}" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required><span aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i></span></span></label>`;

/** What a visitor without a link sees. */
export function homePage(): Safe {
  return layout('Welcome', html`<main class="home"><img src="/static/tally-wave.webp" alt="" width="520" height="520">
<h1>Scan your QR code or open your camera link</h1></main>`);
}

/** What the PD's link opens: how to get the cameras into OBS, and every link they need. */
export function pdPage(): Safe {
  return layout('OBS setup', html`<main class="shell guide">
<div class="board-head"><h1>OBS setup</h1><a id="grid" class="btn secondary" target="_blank" hidden>Watch all cameras</a></div>
<p id="wait" role="status">Loading cameras…</p>
<div id="ready" hidden>
<ol class="steps">
<li><div><h2>Save the scenes</h2><p>One for all cameras, one per team and one per player.</p><label class="choice"><input type="checkbox" id="auto">Between rounds, <strong>Observed player</strong> shows whoever is talking</label></div><button id="save" class="btn lg">Save OBS scenes</button></li>
<li><div><h2>Import them</h2><p>In OBS: <strong>Scene Collection</strong>, <strong>Import</strong>. Choose the file, then pick <strong>ISEC Camera</strong> in the same menu.</p></div></li>
<li><div><h2>Set the video</h2><p><strong>Settings</strong>, <strong>Video</strong>: both resolutions 1920 × 1080, 60 FPS.</p></div></li>
<li><div><h2>Follow the observer</h2><p>On the PC that spectates, put this file in <strong>Counter-Strike Global Offensive\\game\\csgo\\cfg</strong> and restart CS2. The scene <strong>Observed player</strong> then shows whoever they watch.</p><p id="game" role="status"></p><ul id="unknown" class="views"></ul></div><button id="file" class="btn secondary lg">Save CS2 file</button></li>
<li><div><h2>Check it</h2><p>Open every scene once. Each player has a fader in the <strong>Audio Mixer</strong>. The border turns green when they speak.</p></div></li>
</ol>
<section><h2>During the match</h2><dl class="tips">
<div><dt>Another scene of your own</dt><dd>Add a <strong>Browser</strong> source, choose <strong>Add Existing</strong>, then the player’s camera.</dd></div>
<div><dt>Mute a player or hide a camera</dt><dd>Ask an admin.</dd></div>
<div><dt>A new match or new players</dt><dd>Save the scenes and import them again.</dd></div>
<div><dt>A camera stutters</dt><dd>Open its link in Chrome. If it’s smooth there, close other programs. If not, tell an admin.</dd></div>
</dl></section>
<section><h2>Links</h2><p>For vMix, or a source of your own. A team is 1920 × 216, the others 1280 × 720.</p><ul id="views" class="views"></ul></section>
</div>
<dialog id="manual" aria-labelledby="manual-title"><header><h2 id="manual-title">Copy by hand</h2>${closeButton}</header><textarea readonly aria-label="Links" rows="5"></textarea></dialog>
<div class="toast" id="toast" role="status"></div>
</main>`, { styles: ['pd'], scripts: ['pd.js'] });
}

export function loginPage(o: { error?: string }): Safe {
  return layout('Sign in', html`<main class="login"><form method="post" action="/login">
<h1>Sign in</h1>
${o.error ? html`<p class="err" role="alert">${o.error}</p>` : ''}
<label class="field">Username<input name="username" autocomplete="username" required maxlength="64" autofocus></label>
<label class="field">Password<input name="password" type="password" autocomplete="current-password" required maxlength="256"></label>
${codeBoxes('Authenticator code', 'totp', true)}
<button class="btn lg" type="submit">Sign in</button></form></main>`, { styles: ['otp'], scripts: ['otp.js'] });
}

const closeButton = raw(`<button class="btn ghost close" type="button" aria-label="Close"><svg class="icon" aria-hidden="true"><use href="#i-close"/></svg></button>`);

/** At the end of every admin page: the fallback for blocked copying, and the toast. */
const common = html`<dialog id="manual" aria-labelledby="manual-title">
<header><h2 id="manual-title">Copy by hand</h2>${closeButton}</header>
<textarea readonly aria-label="Links" rows="5"></textarea>
</dialog>
<div class="toast" id="toast" role="status"></div>`;
const codeField = codeBoxes('Your authenticator code', 'code');
type Signed = { csrf: string; user: string };

export function matchesPage(o: Signed): Safe {
  return layout('Matches', html`<main class="shell">
<div class="board-head"><h1>Matches</h1><button id="sync" class="btn secondary">Sync now</button></div>
<p id="stale" class="banner" data-kind="warn" role="alert" hidden></p>
<div class="toolbar"><div class="seg" role="group" aria-label="Show"><button data-filter="open" aria-pressed="true">Live and upcoming</button><button data-filter="completed" aria-pressed="false">Finished</button></div>
<label class="search"><svg class="icon" aria-hidden="true"><use href="#i-search"/></svg><input id="search" type="search" placeholder="Team or event" aria-label="Find a team or event" autocomplete="off"></label></div>
<div class="card"><table id="matches" aria-label="Matches" hidden><thead><tr><th scope="col">Match</th><th scope="col">Start</th><th scope="col">Status</th><th scope="col">Station</th></tr></thead><tbody id="rows"></tbody></table>
<div class="empty" id="empty"><h2 id="empty-title">Loading matches…</h2></div></div>
</main>
<dialog id="report" class="wide" aria-labelledby="report-title"><header><h2 id="report-title"></h2>${closeButton}</header>
<table><thead><tr><th scope="col">Player</th><th scope="col">On air</th><th scope="col">Off air</th><th scope="col">Picture</th><th scope="col">Speed</th><th scope="col">Connection</th></tr></thead><tbody id="report-rows"></tbody></table></dialog>
${common}`, { ...o, at: '/matches', styles: ['admin'], scripts: ['matches.js'] });
}

export function settingsPage(o: Signed): Safe {
  return layout('Settings', html`<main class="shell">
<div class="board-head"><h1>Settings</h1><a class="btn secondary" href="/latency">Latency test</a></div>
<p id="stale" class="banner" data-kind="warn" role="alert" hidden></p>
<section class="setting" aria-labelledby="s-face"><h2 id="s-face">Player check</h2>
<div id="face" role="radiogroup" aria-labelledby="s-face">
<label class="choice"><input type="radio" name="mode" value="auto"><strong>Automatic</strong><span>You decide when it can’t.</span></label>
<label class="choice"><input type="radio" name="mode" value="manual"><strong>By hand</strong><span>You compare the pictures.</span></label>
<label class="choice"><input type="radio" name="mode" value="off"><strong>Off</strong></label></div></section>
<section class="setting" aria-labelledby="s-connection"><h2 id="s-connection">Connection</h2>
<div><label class="choice"><input type="checkbox" id="vpn"><strong>Block VPNs</strong><span id="own"></span></label></div></section>
<section class="setting" aria-labelledby="s-privacy"><h2 id="s-privacy">Privacy</h2>
<div><label class="choice"><input type="checkbox" id="hide-ips"><strong>Hide IP addresses from players and PDs</strong><span>Every camera reconnects, and video goes through this server.</span><span id="relay"></span></label>
<label class="field">Delete removed players and their consent records<select id="forget"><option value="0">Never</option><option value="90">After 3 months</option><option value="180">After 6 months</option><option value="365">After a year</option></select></label></div></section>
<section class="setting" aria-labelledby="s-admins"><h2 id="s-admins">Admins</h2>
<div><ul class="list" id="admins"></ul>
<form id="invite" class="row"><label class="field">New admin<input name="username" required maxlength="32" pattern="[a-zA-Z0-9_.\\-]{2,32}" autocomplete="off"></label>${codeField}<button class="btn" type="submit">Create invite</button><p class="err" role="alert"></p></form></div></section>
<section class="setting" aria-labelledby="s-server"><div><h2 id="s-server">Server</h2><p class="muted" id="version"></p></div>
<div><p id="server-state" role="status">Loading…</p><div class="row" id="server-actions" hidden><button class="btn secondary" id="update">Update now</button><button class="btn secondary" id="restart">Restart</button><button class="btn secondary" id="logs">Show logs</button></div>
<label class="choice" id="auto-f" hidden><input type="checkbox" id="auto"><strong>Update by itself</strong><span>Never during a match.</span></label>
<pre id="log" tabindex="0" aria-label="Server logs" hidden></pre></div></section>
<section class="setting" aria-labelledby="s-history"><h2 id="s-history">History</h2>
<div><ul class="list" id="history"></ul><button class="btn secondary" id="older" hidden>Show older</button></div></section>
</main>
<dialog id="invited" aria-labelledby="invited-title"><header><h2 id="invited-title">Send this link</h2>${closeButton}</header>
<p id="invited-text"></p><div class="manage"><button class="btn" id="copy-invite">Copy link</button></div></dialog>
<dialog id="remove-admin" aria-labelledby="remove-title"><header><h2 id="remove-title"></h2>${closeButton}</header>
<form>${codeField}<p class="err" role="alert"></p><button class="btn destructive" type="submit">Remove admin</button></form></dialog>
<dialog id="reset-admin" aria-labelledby="reset-title"><header><h2 id="reset-title"></h2>${closeButton}</header>
<p></p>
<form>${codeField}<p class="err" role="alert"></p><button class="btn" type="submit">Create link</button></form></dialog>
<dialog id="password" aria-labelledby="password-title"><header><h2 id="password-title">Change your password</h2>${closeButton}</header>
<form><input type="text" name="username" value="${o.user}" autocomplete="username" hidden>
<label class="field">Current password<input name="password" type="password" autocomplete="current-password" maxlength="256" required></label>
<label class="field">New password, at least 12 characters<input name="next" type="password" autocomplete="new-password" minlength="12" maxlength="256" required></label>
${codeField}<p class="err" role="alert"></p><button class="btn" type="submit">Change password</button></form></dialog>
${common}`, { ...o, at: '/settings', styles: ['admin', 'otp'], scripts: ['otp.js', 'settings.js'] });
}

export function latencyPage(o: Signed): Safe {
  return layout('Latency test', html`<main class="shell">
<div class="board-head"><h1>Latency test</h1></div>
<p class="muted">Fill the player’s picture with the box below, then start.</p>
<form id="setup" class="row panel"><label class="field">PD access<select id="access" required></select></label><label class="field">Live player<select id="player" required></select></label><button class="btn" type="submit">Start test</button><p class="err" id="error" role="alert"></p></form>
<div class="lat"><div class="flash" id="flash"><p id="step" role="status">Not started</p></div><div><video id="video" muted playsinline autoplay></video>
<dl><div><dt>Typical delay</dt><dd id="median">–</dd></div><div><dt>Slowest 5%</dt><dd id="p95">–</dd></div><div><dt>Network round trip</dt><dd id="rtt">–</dd></div><div><dt>Flashes seen</dt><dd id="seen">–</dd></div></dl></div></div>
</main>${common}`, { ...o, styles: ['admin'], scripts: ['latency.js'] });
}

export function joinPage(): Safe {
  return layout('Join', html`<main class="login"><form id="join" hidden>
<h1 id="title">Join ISEC Camera</h1><p>Your username is <strong id="name"></strong>.</p>
<input type="text" name="username" autocomplete="username" hidden>
<label class="field">Choose a password<input name="password" type="password" autocomplete="new-password" minlength="12" maxlength="256" required></label>
<p>Scan with an authenticator app, such as Google Authenticator.</p>
<img id="qr" alt="QR code for your authenticator app" width="208" height="208">
<details><summary>Can’t scan it?</summary><p><code id="key"></code></p></details>
${codeBoxes('6-digit code from the app', 'code')}
<p class="err" role="alert"></p><button class="btn lg" type="submit">Create account</button></form>
<p id="wait" role="status">Checking your invite…</p></main><div class="toast" id="toast" role="status"></div>`, { styles: ['otp'], scripts: ['otp.js', 'join.js'] });
}

export function dashboardPage(o: Signed): Safe {
  return layout('Players', html`<main class="shell">
<div class="board-head"><h1>Players</h1>
<button id="access" class="btn secondary">PD access</button>
<button id="add" class="btn"><svg class="icon" aria-hidden="true"><use href="#i-plus"/></svg>Add players</button></div>
<p id="stale" class="banner" data-kind="warn" role="alert" hidden></p>
<section class="panel" id="reviews" aria-labelledby="reviews-title" hidden><h2 id="reviews-title">Is this really them?</h2><ul class="faces" id="review-list"></ul></section>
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
<label id="pd-pick">View links for <select id="pd-select"></select></label>
<button id="copy-grid" class="btn secondary">Copy grid link</button>
<button id="copy-all" class="btn secondary">Copy view links</button>
<button id="copy-pd" class="btn">Copy PD link</button>
</div>
<table id="lineup" aria-label="Players" hidden>
<thead><tr><th scope="col">Player</th><th scope="col">Status</th><th scope="col">Picture</th><th scope="col">Bitrate</th><th scope="col">On air</th><th scope="col">Links</th></tr></thead>
<tbody id="board"></tbody></table>
<div class="empty" id="empty"><h2 id="empty-title">Loading players…</h2>
<button id="clear" class="btn secondary" hidden>Clear filters</button></div>
</div>
</main>
<dialog id="pick" class="wide" aria-labelledby="pick-title">
<header><h2 id="pick-title">Add players</h2>${closeButton}</header>
<form id="picker"><div class="toolbar"><label class="search"><svg class="icon" aria-hidden="true"><use href="#i-search"/></svg><input id="pick-search" type="search" placeholder="Search" aria-label="Find a player, team or school" autocomplete="off" autofocus></label>
<button class="btn ghost" type="button" id="by-hand">Not on ISEC</button></div>
<div id="people" tabindex="-1"></div><p id="pick-none" class="muted" role="status"></p>
<p class="err" role="alert"></p><button class="btn lg" type="submit" id="pick-add" disabled>Add players</button></form>
</dialog>
<dialog id="added" aria-labelledby="added-title"><header><h2 id="added-title"></h2>${closeButton}</header>
<div class="row"><button class="btn" id="added-cards">Save all cards</button><button class="btn secondary" id="added-links">Copy camera links</button></div></dialog>
<dialog id="create" aria-labelledby="create-title">
<header><h2 id="create-title">Add player</h2>${closeButton}</header>
<form id="add-player"><label class="field">Name<input name="name" required maxlength="48" autocomplete="off" autofocus></label>
<div id="add-photo"><label class="field">Photo for the player check<input type="file" name="photo" accept="image/*"></label></div>
<p class="err" role="alert"></p><button class="btn" type="submit">Create camera link</button></form>
</dialog>
<dialog id="player-link" aria-labelledby="link-title">
<header><h2 id="link-title"></h2>${closeButton}</header>
<div id="secret"></div>
<div class="photo" id="photo"><img id="photo-img" alt="Photo used for the player check" hidden><div><p id="photo-text"></p><p class="muted" id="photo-live" hidden>A new photo stops this camera until they pass.</p>
<div class="row"><button class="btn secondary" id="photo-pick">Add photo</button><button class="btn ghost" id="photo-remove" hidden>Remove photo</button></div></div><input type="file" id="photo-file" accept="image/*" hidden></div>
<div class="manage"><p id="vpn-from" class="banner" data-kind="warn" hidden></p><button class="btn secondary" id="allow" hidden>Skip check</button><button class="btn secondary" id="recheck" hidden>Check again</button><button class="btn secondary" id="vpn" hidden></button><button class="btn secondary" id="rotate">Replace link</button><button class="btn destructive" id="remove">Remove player</button></div>
</dialog>
<dialog id="pd" aria-labelledby="pd-title">
<header><h2 id="pd-title">PD access</h2>${closeButton}</header>
<ul class="list" id="pd-list"></ul>
<form id="add-pd"><label class="field">Name<input name="name" required maxlength="48" autocomplete="off"></label>
<label class="field">Players<select name="stream" id="pd-scope"><option value="">All players</option></select></label>
<label class="field">Expires<select name="hours"><option value="12">In 12 hours</option><option value="48">In 2 days</option><option value="168">In 7 days</option><option value="0">Never</option></select></label>
<p class="err" role="alert"></p><button class="btn" type="submit">Create access</button></form>
</dialog>
${common}`, { ...o, at: '/', styles: ['admin'], scripts: ['admin.js'] });
}

export function playerPage(): Safe {
  // player.js fills in the words again from player-i18n.js; data-t keys name them.
  return layout('Camera', html`<div class="player-wrap"><main class="player" id="player">
<div class="p-title"><h1 id="who">Camera</h1><span id="state" class="badge" data-state="idle" data-t="idle">Not live</span></div>
<div class="stage"><video id="preview" autoplay muted playsinline></video><div class="hint" id="hint"><p id="hint-text" data-t="checking" role="status">Checking your link…</p>
<button type="button" id="retry" class="btn" data-t="retry" hidden>Try again</button></div><div class="guide" id="guide" aria-hidden="true" hidden><span class="way"><i></i><i></i><i></i></span><b class="tick"></b></div><p class="hint" id="away" data-t="away" hidden></p><p class="cue" id="cue" role="status" hidden></p></div>
<section class="setup" id="setup" aria-labelledby="su-h" hidden><div class="progress" id="su-bar" role="img"><i></i><i></i><i></i><i></i></div>
<img class="tally" id="su-img" alt="" width="520" height="520"><h2 id="su-h" tabindex="-1"></h2><div id="su-body" class="setup"></div></section>
<div class="p-controls">
<div class="field" id="facing" role="group" aria-labelledby="facing-l" hidden><span id="facing-l" data-t="camera">Camera</span><div class="seg">
<button type="button" data-facing="front" aria-pressed="true" data-t="front">Front</button><button type="button" data-facing="back" aria-pressed="false" data-t="back">Back</button></div></div>
<label class="field" id="camera-f" hidden><span data-t="lens">Camera</span><select id="camera" disabled></select></label>
<label class="field" id="mic-f" hidden><span data-t="mic">Microphone</span><select id="mic"></select></label>
<label class="field"><span data-t="quality">Quality</span><select id="quality" disabled><option value="low" data-t="q-low">360p</option><option value="ld" data-t="q-ld" selected>480p</option><option value="sd" data-t="q-sd">720p</option></select></label>
<p id="pre" class="muted" aria-live="polite"></p>
<p id="msg" class="banner" role="status" aria-live="polite"></p>
<button id="go" class="btn lg" disabled data-t="go">Go live</button>
<button id="test" class="btn lg secondary" type="button" disabled data-t="test">Test my setup</button>
<button id="mute" class="btn lg secondary" type="button" hidden></button><p id="mic-why" class="muted" role="status"></p>
</div>
<dl class="stats" id="stats" hidden><div><dt data-t="res">Resolution</dt><dd id="s-res">–</dd></div><div><dt data-t="fps">Frame rate</dt><dd id="s-fps">–</dd></div><div><dt data-t="br">Bitrate</dt><dd id="s-br">–</dd></div><div><dt data-t="codec">Codec</dt><dd id="s-codec">–</dd></div></dl>
</main></div>`, { styles: ['player'], scripts: ['player.js'], stay: true, me: true });
}
