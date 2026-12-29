import { it, expect } from 'vitest';
import { createIsec, parseFeed } from '../src/isec-feed.js';
import { needed } from '../src/consent.js';
import { fakeIsec, matchday, SECRET } from './fake-isec.js';

it('preserves the age prompt until age is known', () => {
  const { state } = fakeIsec();
  for (const [input, prompt] of [[null, 'age'], [undefined, 'age'], ['false', 'age'], [true, 'parent'], [false, 'self']]) {
    state.feed.teams[0].players[0].under14 = input;
    expect(needed(parseFeed(JSON.stringify(state.feed)).teams[0]!.players[0]!.under14)).toBe(prompt);
  }
});

it('shares overlapping reads and only publishes a durable roster', async () => {
  const { state, get } = fakeIsec();
  let saved: string | undefined, fail = false;
  const open = () => createIsec({ origin: 'https://test.invalid', secret: SECRET, saved, fetch: get,
    save(raw) { if (fail) throw new Error('write failed'); saved = raw; } });
  const c = open();
  await Promise.all([c.sync(), c.sync()]);
  expect(state.calls).toHaveLength(1);
  state.feed.version = 'v2';
  fail = true;
  expect(await c.sync()).toBe(false);
  expect(c.feed.version).toBe('v1');
  expect(open().feed.version).toBe('v1');
  fail = false;
  expect(await c.sync()).toBe(true);
  expect(open().feed.version).toBe('v2');
  expect(await c.sync()).toBe(false);
});

it('retries station writes on the next unchanged feed', async () => {
  const m = await matchday();
  m.isec.state.feed.matches[0].status = 'completed';
  m.isec.state.feed.version = 'new';
  m.db.raw.exec("CREATE TRIGGER full BEFORE UPDATE ON stations BEGIN SELECT RAISE(ABORT,'write error'); END");
  expect((await m.admin('POST', '/api/matches/sync')).json().error).toBeTruthy();
  expect(m.db.station(1)?.endsAt).toBeNull();
  m.db.raw.exec('DROP TRIGGER full');
  expect((await m.admin('POST', '/api/matches/sync')).json().error).toBeNull();
  expect(m.isec.state.calls.at(-1)?.headers['if-none-match']).toContain('new');
  expect(m.db.station(1)?.endsAt).toBeGreaterThan(0);
});

it('keeps an old report searchable after 300 upcoming matches', async () => {
  const m = await matchday();
  const feed = m.isec.state.feed;
  feed.matches = Array.from({length: 305}, (_,i) => ({ ...feed.matches[0], id: 'm' + i, status: 'upcoming' }));
  feed.matches.push({ ...feed.matches[0], id: 'old', start: '2023-01-01T00:00:00Z', status: 'completed' });
  feed.version = 'v2';
  m.db.saveReport('old', 'temp', Date.now(), '{}');
  await m.admin('POST', '/api/matches/sync');
  const data = (await m.admin('GET', '/api/matches')).json();
  expect(data.matches.at(-1)).toMatchObject({ id: 'old', report: true });
});

it('rejects stale station actions across stop, sync, clear and reassignment', async () => {
  const m = await matchday();
  const current = async () => (await m.admin('GET', '/api/matches')).json();
  const revision = (await current()).revisions[0];
  expect((await m.admin('POST', '/api/stations/1', { action: 'end', revision })).statusCode).toBe(200);
  const stopped = m.db.station(1)!.endsAt;
  for (const status of ['completed', 'upcoming', 'live']) {
    m.isec.state.feed.version = status;
    m.isec.state.feed.matches[0].status = status;
    await m.admin('POST', '/api/matches/sync');
    expect(m.db.station(1)!.endsAt).toBe(stopped);
  }
  for (const action of ['keep', 'clear', 'seat', 'end']) {
    expect((await m.admin('POST', '/api/stations/1', { action, match: 'm1', revision })).statusCode).toBe(409);
  }
  m.isec.state.feed.teams[0].players[0].benched = true;
  m.isec.state.feed.version = 'v3';
  await m.admin('POST', '/api/matches/sync');
  expect((await current()).matches[0].changed).toBe(true);
  expect((await m.admin('POST', '/api/stations/1', { action: 'seat', match: 'm1', version: 'v1' })).statusCode).toBe(409);
  expect(m.player('M1-A1').ref).toBe('a1');
  await m.admin('POST', '/api/stations/1', { action: 'clear' });
  expect((await m.admin('POST', '/api/stations/1', { action: 'seat', match: 'm1', revision: 0 })).statusCode).toBe(409);
  expect(m.db.station(1)).toBeUndefined();
});
