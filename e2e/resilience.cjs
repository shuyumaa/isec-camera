// Additional controls for the offline lineups rehearsal. Only synthetic media, local
// browser network emulation and in-process requests to the disposable control app.
const { randomBytes } = require('node:crypto');
const assert = require('node:assert/strict');
const network = require('./webrtc-network.cjs');

module.exports = async function install(page, app, seats) {
  const { newSessionId } = await import('../control/dist/auth.js');
  const { db, cfg, direct } = app.ctx;
  const session = newSessionId(), csrf = randomBytes(32).toString('base64url');
  const admin = db.createAdmin('practice', 'unused', 'unused');
  db.createSession(session.hash, admin.id, csrf, Date.now() + 3600000);
  const post = async (url, payload) => (await app.inject({ method: 'POST', url, payload,
    headers: { origin: cfg.publicOrigin, cookie: '__Host-isec=' + session.id, 'x-csrf': csrf } })).statusCode;

  const apply = await network(page);
  await apply();
  await page.exposeFunction('blockMedia', blocked => apply({ packetLoss: blocked ? 100 : 0 }));
  await page.exposeFunction('air', (i, change) => post('/api/players/air',
    { ids: [db.playerByStream(seats[i].stream).id], ...change }));
  await page.exposeFunction('policy', change => post('/api/settings/addresses', change));
  let offline = false;
  await page.exposeFunction('controlOffline', down => {
    offline = down;
    direct.wake(seats[0].stream);
  });
  const counts = { droppedPolls: 0, repairs: 0, forbidden: 0, hiddenPolls: 0 };
  await page.exposeFunction('networkCounts', () => counts);
  const privateStreams = new Set();
  // Only inspect the privacy-mode server list. No view opens in this mode, so
  // Chromium never contacts the fixture's placeholder relay.
  cfg.turn = ['turn:unused.invalid:3478'];
  return {
    counts,
    drop(path, request) {
      if (offline && path === '/api/player/direct' && request.postDataJSON().token === seats[0].token) {
        counts.droppedPolls++;
        return true;
      }
      return false;
    },
    observe(target, request, response) {
      const method = request.method(), path = target.pathname;
      if (path.startsWith('/api/direct/') && method !== 'DELETE') {
        if (method === 'PATCH' && response.statusCode === 200) counts.repairs++;
        if (target.searchParams.has('route') || /\btyp\s+relay\b/i.test(request.postData())
            || /\btyp\s+relay\b/i.test(response.body)) counts.forbidden++;
      }
    },
    // Never pass the placeholder relay to a browser in Direct only.
    allowPolicy(path, request, message) {
      if (message.directOnly || !message.ice || !message.ice.length) return false;
      const privateOnly = db.setting('hide-ips') === 'on';
      const relay = message.ice.at(-1);
      if (db.setting('direct-only') === 'on' || message.ice.length !== (privateOnly ? 1 : 2)
          || relay.urls.length !== 1 || relay.urls[0] !== cfg.turn[0] || !relay.credential || !relay.username) return false;
      if (path === '/api/player/direct') {
        if (message.offers.length || message.keep.length) return false;
        if (privateOnly) {
          privateStreams.add(request.postDataJSON().token);
          counts.hiddenPolls = privateStreams.size;
        }
      }
      return true;
    },
    verify() {
      assert.equal(counts.forbidden, 0, 'Unexpected relay or fallback request');
      assert.equal(counts.repairs, 10, 'A view did not renegotiate in place');
      assert.equal(counts.hiddenPolls, 10, 'A player missed privacy mode');
      assert.ok(counts.droppedPolls > 0, 'Control outage was not applied');
    },
  };
};
