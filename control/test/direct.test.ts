import { describe, it, expect } from 'vitest';
import { setTimeout as sleep } from 'node:timers/promises';
import { createDirect, type DirectError, MAX_VIEWS, MAX_VIEWS_PER_TOKEN, VIEW_MEMORY_MS } from '../src/direct.js';

const S = 'aaaaaaaaaaaa';
const mk = (opts = {}) => {
  const d = createDirect({ holdMs: 60, answerMs: 150, ttlMs: 100, ...opts });
  const poll = (o: Partial<Parameters<typeof d.poll>[0]> = {}) =>
    d.poll({ stream: S, player: 'p1', tab: 't1', start: false, have: [], ...o });
  const state = async (o: Parameters<typeof poll>[0] = {}) => {
    const r = await poll(o);
    if (r === 'replaced') throw new Error('replaced');
    return r;
  };
  /** Start a station and put one offer through to it; returns the id the player saw and the viewer's promise. */
  const offered = async (viewer = 'v1', have: string[] = []) => {
    const answer = d.offer(S, viewer, 'v=0 offer');
    answer.catch(() => {});
    const { offers, keep } = await state({ have });
    return { id: offers.at(-1)!.id, keep, answer };
  };
  const answered = async (viewer = 'v1', have: string[] = []) => {
    const o = await offered(viewer, have);
    d.answer(S, 'p1', o.id, 'v=0 answer');
    await o.answer;
    return o.id;
  };
  return { d, poll, state, offered, answered };
};
const code = (p: Promise<unknown>) => p.then(() => 0, e => (e as DirectError).code);
/** Resolves true when `p` settles without waiting out a hold. */
const soon = async (p: Promise<unknown>) => Promise.race([p.then(() => true), sleep(20).then(() => false)]);

describe('direct view broker', () => {
  it('refuses an offer when nobody is live', async () => {
    const { d } = mk();
    expect(await code(d.offer(S, 'v1', 'v=0'))).toBe(404);
  });

  it('still knows the page that was on air after its network dropped for a moment, and no other', async () => {
    const { d, poll } = mk({ memoryMs: 250 });
    await poll({ start: true, have: ['start'] });
    await sleep(130);
    expect(d.online(S)).toBeUndefined();
    expect([d.holds(S, 't1'), d.holds(S, 't2')]).toEqual([true, false]);
    await sleep(200);
    expect(d.holds(S, 't1')).toBe(false);
  });

  it('wakes a held poll with the offer and resolves it with the answer', async () => {
    const { d, state } = mk({ holdMs: 5000 });
    const held = state({ start: true });
    const answer = d.offer(S, 'v1', 'v=0 offer');
    const { offers, keep } = await held;
    expect(offers).toEqual([{ id: offers[0]!.id, sdp: 'v=0 offer' }]);
    expect(offers[0]!.id).toMatch(/^[\w-]{22}$/);
    expect(keep).toEqual([offers[0]!.id]);
    expect(d.answer(S, 'p1', offers[0]!.id, 'v=0 answer')).toBe(true);
    expect(await answer).toEqual({ id: offers[0]!.id, sdp: 'v=0 answer' });
    expect(d.answer(S, 'p1', offers[0]!.id, 'v=0 again')).toBe(false);
    expect(d.online(S)).toMatchObject({ player: 'p1', views: 1 });
  });

  it('times out an unanswered offer and drops it from keep', async () => {
    const { d, state, offered } = mk({ holdMs: 5000, answerMs: 40 });
    await state({ start: true, have: ['start'] });
    const { id, answer } = await offered();
    const held = state({ have: [id] });
    expect(await code(answer)).toBe(504);
    expect((await held).keep).toEqual([]);
    expect(d.answer(S, 'p1', id, 'v=0 late')).toBe(false);
  });

  it('rejects a refused offer with 503', async () => {
    const { d, state, offered } = mk();
    await state({ start: true });
    const { id, answer } = await offered();
    expect(d.answer(S, 'p2', id, null)).toBe(false);
    expect(d.answer(S, 'p1', id, null)).toBe(true);
    expect(await code(answer)).toBe(503);
    expect(d.online(S)!.views).toBe(0);
  });

  it('allows four views', async () => {
    const { d, state } = mk();
    await state({ start: true });
    for (let i = 0; i < MAX_VIEWS; i++) d.offer(S, 'v' + i, 'v=0').catch(() => {});
    expect(await code(d.offer(S, 'v5', 'v=0'))).toBe(503);
    d.drop(S);
  });

  it('returns at once when the player holds an id it may not keep', async () => {
    const { state } = mk({ holdMs: 5000 });
    await state({ start: true, have: ['start'] });
    const poll = state({ have: ['unknown'] });
    expect(await soon(poll)).toBe(true);
    expect((await poll).keep).toEqual([]);
  });

  it('holds a poll that has nothing to report', async () => {
    const { state } = mk();
    await state({ start: true, have: ['start'] });
    expect(await soon(state())).toBe(false);
  });

  it('removes an answered view missing from have, which frees a slot', async () => {
    const { d, state, answered } = mk();
    await state({ start: true });
    const have: string[] = [];
    for (let i = 0; i < MAX_VIEWS; i++) have.push(await answered('v' + i, [...have]));
    expect((await state({ have: have.slice(1) })).keep).toEqual(have.slice(1));
    d.offer(S, 'v9', 'v=0').catch(() => {});
    expect(d.online(S)!.views).toBe(MAX_VIEWS);
    d.drop(S);
  });

  it('does not redeliver an offer in have, nor remove one still waiting that is not', async () => {
    const { d, state, offered } = mk();
    await state({ start: true });
    const { id } = await offered();
    expect(await state({ have: [id] })).toEqual({ offers: [], keep: [id] });
    expect((await state()).offers.map(o => o.id)).toEqual([id]);
    d.drop(S);
  });

  it('lets only the viewer that made a view end it', async () => {
    const { d, state, answered } = mk({ holdMs: 5000 });
    await state({ start: true, have: ['start'] });
    const id = await answered();
    const held = state({ have: [id] });
    expect(d.end(id, 'other')).toBe(false);
    expect(await soon(held)).toBe(false);
    expect(d.end(id, 'v1')).toBe(true);
    expect((await held).keep).toEqual([]);
    expect(d.end(id, 'v1')).toBe(false);
  });

  it('sweeps views that lost permission and stations that lost their player', async () => {
    const { d, state, offered, answered } = mk({ holdMs: 5000 });
    await state({ start: true, have: ['start'] });
    const a = await answered('gone'), b = await answered('stays', [a]);
    const held = state({ have: [a, b] });
    d.sweep({ station: () => true, view: hash => hash !== 'gone' });
    expect((await held).keep).toEqual([b]);

    const pending = await offered('new', [b]);
    const next = state({ have: [b, pending.id] });
    d.sweep({ station: () => false, view: () => true });
    expect(await code(pending.answer)).toBe(404);
    expect((await next).keep).toEqual([]);
    expect(d.online(S)).toBeUndefined();
  });

  it('hands the station to a newer tab', async () => {
    const { d, state, poll, answered } = mk({ holdMs: 5000 });
    await state({ start: true, have: ['start'] });
    const id = await answered();
    const old = poll({ have: [id] });
    const newer = poll({ tab: 't2', start: true });
    expect(await old).toBe('replaced');
    expect(await poll({ have: [id] })).toBe('replaced');
    expect(d.online(S)!.views).toBe(0);
    d.leave(S, 't1');                       // the replaced tab cannot end the station
    expect(d.online(S)).toBeDefined();
    d.leave(S, 't2');
    expect(await newer).toEqual({ offers: [], keep: [] });
    expect(d.online(S)).toBeUndefined();
  });

  it('releases an earlier held poll when the same tab polls again', async () => {
    const { d, state } = mk({ holdMs: 5000 });
    const first = state({ start: true });
    const second = state();
    expect(await soon(first)).toBe(true);
    d.drop(S);
    await second;
  });

  it('expires a station some time after its last poll ended, never while one is held', async () => {
    const { d, state } = mk({ holdMs: 200, ttlMs: 50 });
    const held = state({ start: true });
    expect(d.online(S, Date.now() + 60_000)).toBeDefined();
    await held;
    expect(d.online(S)).toBeDefined();
    await sleep(70);
    expect(d.online(S)).toBeUndefined();
    await state({ have: ['start'] });   // a poll without start creates a station again
    expect(d.online(S)).toBeDefined();
  });

  it('ends a held poll when the request is aborted', async () => {
    const { d, state } = mk({ holdMs: 5000 });
    const gone = new AbortController();
    const held = state({ start: true, signal: gone.signal });
    gone.abort();
    expect(await soon(held)).toBe(true);
    expect(await soon(state({ signal: gone.signal }))).toBe(true);
    d.drop(S);
  });

  it('lets a different player on the same stream take over', async () => {
    const { d, state, poll, offered } = mk({ holdMs: 5000 });
    await state({ start: true, have: ['start'] });
    const { id, answer } = await offered();
    const old = poll({ have: [id] });
    const next = poll({ player: 'p2', tab: 't2' });
    expect(await old).toEqual({ offers: [], keep: [] });
    expect(await code(answer)).toBe(404);
    expect(d.online(S)).toMatchObject({ player: 'p2', views: 0 });
    d.drop(S);
    await next;
  });

  it('lets one viewer token hold three of a player\'s views', async () => {
    const { d, state } = mk();
    await state({ start: true });
    expect(MAX_VIEWS_PER_TOKEN).toBe(4);
    for (let i = 0; i < MAX_VIEWS_PER_TOKEN; i++) d.offer(S, 'greedy', 'v=0').catch(() => {});
    expect(await code(d.offer(S, 'greedy', 'v=0'))).toBe(503);
    d.offer(S, 'other', 'v=0').catch(() => {});
    expect(d.online(S)!.views).toBe(MAX_VIEWS);
    d.drop(S);
  });

  it('removes a pending view when its viewer disconnects', async () => {
    const { d, state } = mk({ holdMs: 5000, answerMs: 5000 });
    await state({ start: true, have: ['start'] });
    const gone = new AbortController();
    const answer = d.offer(S, 'v1', 'v=0', gone.signal);
    const { offers } = await state();
    const held = state({ have: [offers[0]!.id] });
    gone.abort();
    expect(await code(answer)).toBe(404);
    expect((await held).keep).toEqual([]);
    expect(await code(d.offer(S, 'v1', 'v=0', gone.signal))).toBe(404);
    expect(d.online(S)!.views).toBe(0);
  });

  it('remembers an offline station and its views, so a returning tab keeps its pictures', async () => {
    const { d, state, poll, answered } = mk({ ttlMs: 40, memoryMs: 400 });
    expect(VIEW_MEMORY_MS).toBe(75_000);
    await state({ start: true });
    const id = await answered();
    const before = d.online(S)!.since;
    await sleep(60);
    expect(d.online(S)).toBeUndefined();
    expect(await code(d.offer(S, 'v2', 'v=0'))).toBe(404);
    expect(await poll({ tab: 't2' })).toBe('replaced');
    expect((await state({ have: [id] })).keep).toEqual([id]);
    expect(d.online(S)!.views).toBe(1);
    expect(d.online(S)!.since).toBeGreaterThan(before);
  });

  it('keeps enforcing while a station is offline, and forgets it in the end', async () => {
    const { d, state, answered } = mk({ ttlMs: 30, memoryMs: 150 });
    await state({ start: true });
    const a = await answered('gone'), b = await answered('stays', [a]);
    await sleep(40);
    d.sweep({ station: () => true, view: hash => hash !== 'gone' });
    expect((await state({ have: [a, b] })).keep).toEqual([b]);
    await sleep(200);
    expect((await state({ have: [b] })).keep).toEqual([]);
  });

  it('counts a touch as the player still being there', async () => {
    const { d, state } = mk({ holdMs: 10, ttlMs: 60 });
    await state({ start: true });
    for (let i = 0; i < 4; i++) { await sleep(25); d.touch(S, 'p1'); }
    expect(d.online(S)).toBeDefined();
    await sleep(80);
    d.touch(S, 'somebody-else');
    expect(d.online(S)).toBeUndefined();
    d.touch(S, 'p1');
    expect(d.online(S)).toBeDefined();
  });

  it('ends a view only on the stream it belongs to', async () => {
    const { d, state, answered } = mk();
    await state({ start: true });
    const id = await answered();
    expect(d.end(id, 'v1', 'bbbbbbbbbbbb')).toBe(false);
    expect(d.end(id, 'v1', S)).toBe(true);
  });

  describe('a view that is up', () => {
    const up = async () => {
      const m = mk({ holdMs: 5000, answerMs: 60 });
      await m.poll({ start: true, have: ['start'], renews: true });
      const id = await m.answered();
      await soon(m.poll({ have: [id, 'x'], renews: true }));
      return { ...m, id };
    };
    it('is agreed on again without leaving its place', async () => {
      const { d, poll, state, id } = await up();
      const held = state({ have: [id], renews: true });
      const answer = d.renew(S, id, 'v1', 'v=0 again', { route: 'relay', small: true });
      expect(await held).toEqual({ offers: [{ id, sdp: 'v=0 again', route: 'relay', small: true, rev: 1 }], keep: [id] });
      const next = state({ have: [id + ':1'], renews: true });
      expect(await soon(next)).toBe(false);                 // it is known now
      expect(d.answer(S, 'p1', id, 'v=0 old', 0)).toBe(false);
      expect(d.answer(S, 'p1', id, 'v=0 yes', 1)).toBe(true);
      expect(await answer).toEqual({ id, sdp: 'v=0 yes' });
      expect(d.online(S)!.views).toBe(1);
      d.drop(S); await next; void poll;
    });
    it('stays as it was when the player refuses, or doesn’t answer', async () => {
      const { d, state, id } = await up();
      const refused = d.renew(S, id, 'v1', 'v=0');
      expect(d.answer(S, 'p1', id, null, 1)).toBe(true);
      expect(await code(refused)).toBe(503);
      expect(await code(d.renew(S, id, 'v1', 'v=0'))).toBe(504);
      expect(d.online(S)!.views).toBe(1);
      const again = d.renew(S, id, 'v1', 'v=0');
      const { offers } = await state({ have: [id + ':2'], renews: true });
      expect(offers[0]!.rev).toBe(3);
      d.answer(S, 'p1', id, 'v=0 yes', 3); await again;
    });
    it('is only its own viewer’s, one question at a time, and only for a page that understands', async () => {
      const { d, state, id } = await up();
      expect(await code(d.renew(S, id, 'v2', 'v=0'))).toBe(404);
      expect(await code(d.renew(S, 'nope', 'v1', 'v=0'))).toBe(404);
      const first = d.renew(S, id, 'v1', 'v=0'); first.catch(() => {});
      expect(await code(d.renew(S, id, 'v1', 'v=0'))).toBe(409);
      expect(await code(first)).toBe(504);
      const old = state({ have: [id] });
      expect(await code(d.renew(S, id, 'v1', 'v=0'))).toBe(409);
      d.drop(S); await old;
    });
    it('counts predecessors and successors against the view limits', async () => {
      const { d, state, id } = await up();
      const have = [id], own = [id];
      const add = async (viewer: string) => { const a = d.offer(S, viewer, 'v=0'); const { offers } = await state({ have, renews: true }); d.answer(S, 'p1', offers[0]!.id, 'v=0 yes'); const next = (await a).id; have.push(next); return next; };
      for (let i = 1; i < MAX_VIEWS_PER_TOKEN; i++) own.push(await add('v1'));
      const over = (from: string, viewer = 'v1') => d.offer(S, viewer, 'v=0 b', undefined, { route: 'relay', instead: from });
      expect(await code(d.offer(S, 'v1', 'v=0'))).toBe(503);
      expect(await code(over(id))).toBe(503);                       // the token's four predecessors still count
      const other = await add('v2');
      expect(await code(over(other, 'v2'))).toBe(503);              // all five predecessors still count
      expect(await code(over(id, 'v2'))).toBe(404);
      expect(await code(over('nope'))).toBe(404);
      d.end(id, 'v1');                                              // capacity for one handoff
      const answer = over(own[1]!);
      const { offers, keep } = await state({ have, renews: true });
      expect(offers).toMatchObject([{ route: 'relay', instead: own[1] }]); expect(keep).toHaveLength(MAX_VIEWS);
      expect(await code(over(own[2]!))).toBe(503);                  // the leaving predecessor and successor both count
      d.answer(S, 'p1', offers[0]!.id, 'v=0 yes');
      const next = (await answer).id;
      expect(await code(over(next))).toBe(409);                      // while the old one is still there
      expect(await code(d.offer(S, 'v3', 'v=0'))).toBe(503);
      expect(d.online(S)!.views).toBe(MAX_VIEWS);
      d.drop(S);
    });
    it('goes soon after somebody took over, but stays if they gave up', async () => {
      const m = mk({ leaveMs: 40, answerMs: 20 }), { d, state } = m;
      await m.poll({ start: true, have: ['start'], renews: true });
      const id = await m.answered();
      await state({ have: [id], renews: true });
      expect(await code(d.offer(S, 'v1', 'v=0', undefined, { instead: id }))).toBe(504);
      await sleep(60); expect(d.online(S)!.views).toBe(1);
      const answer = d.offer(S, 'v1', 'v=0', undefined, { instead: id });
      const { offers } = await state({ have: [id], renews: true });
      d.answer(S, 'p1', offers[0]!.id, 'v=0 yes'); await answer;
      const held = state({ have: [id, offers[0]!.id], renews: true });
      expect((await held).keep).toEqual([offers[0]!.id]);
    });
    it('ends while it is asked about, if its player closed it', async () => {
      const { d, state, id } = await up();
      const answer = d.renew(S, id, 'v1', 'v=0'); answer.catch(() => {});
      await state({ have: ['x'], renews: true });
      expect(await code(answer)).toBe(404);
      expect(d.online(S)!.views).toBe(0);
    });
  });
});
