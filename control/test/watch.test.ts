import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// @ts-ignore browser module (plain JS)
import { createHold, firstFrame, HOLD_MS, parseLink, watch } from '../public/watch.js';
// @ts-ignore browser module (plain JS)
import { createSharer, DEAD_MS, GRACE_MS } from '../public/direct.js';
// @ts-ignore browser module (plain JS)
import { iceGathered } from '../public/player-core.js';
// @ts-ignore browser module (plain JS)
import { createMemory, createRouter, waysFor, WINDOW_MS } from '../public/route.js';
import { createDirect } from '../src/direct.js';

const ICE = [{ urls: ['stun:cam.test:3478'] }, { urls: ['turn:cam.test:3478'], username: 'u', credential: 'c' }];
const TOKEN = 'T'.repeat(43), STREAM = 'abcdefghij12';
const flush = () => vi.advanceTimersByTimeAsync(0);
const deferred = <T>() => { let resolve!: (v: T) => void, reject!: (e: Error) => void; const promise = new Promise<T>((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };

let pcs: FakePC[] = [];
class FakePC {
  connectionState = 'new'; iceGatheringState = 'complete'; localDescription = { sdp: 'v=0 local' };
  remote: unknown; frames = 0; packets = 0; missing = 0; ontrack: ((e: object) => void) | null = null;
  listeners: (() => void)[] = [];
  transceivers: any[] = [];
  constructor(public config: unknown) { pcs.push(this); }
  addTransceiver(kind: unknown, init: { direction: string }) {
    const t = { direction: init.direction, setCodecPreferences: vi.fn(), sender: sender(), receiver: { transport: { state: 'connected' }, getStats: async () => new Map([['v', { type: 'inbound-rtp', kind: 'video', framesDecoded: this.frames, packetsReceived: this.packets, packetsLost: this.missing, nackCount: 0 }]]) } };
    this.transceivers.push(t);
    return t;
  }
  getTransceivers() { return this.transceivers; }
  async setLocalDescription() { if (this.connectionState === 'closed') throw new Error('closed'); }
  async setRemoteDescription(d: { type: string; sdp: string }) {
    if (d.sdp === 'v=0 broken') throw new Error('bad sdp');
    this.remote = d;
    if (d.type === 'offer') this.addTransceiver('video', { direction: 'recvonly' });
    if (d.sdp.endsWith(' mic')) this.addTransceiver('audio', { direction: 'recvonly' });
  }
  gathering = new Set<() => void>();
  addEventListener(type: string, fn: () => void) { if (type === 'connectionstatechange') this.listeners.push(fn); else this.gathering.add(fn); }
  removeEventListener(_type: string, fn: () => void) { this.gathering.delete(fn); }
  become(state: string) { this.connectionState = state; for (const fn of this.listeners) fn(); }
  close() { this.connectionState = 'closed'; }
  signalingState = 'stable'; restarts = 0;
  setConfiguration(c: unknown) { this.config = c; }
  restartIce() { this.restarts++; }
}
const sender = () => { const s = { track: null as unknown, streams: [] as unknown[], limits: undefined as any, setStreams: (...x: unknown[]) => { s.streams = x; }, getParameters: () => ({ encodings: [{}] }), setParameters: async (p: unknown) => { s.limits = p; }, replaceTrack: async (t: unknown) => { s.track = t; } }; return s; };

beforeEach(() => {
  pcs = [];
  vi.useFakeTimers();
  vi.stubGlobal('RTCPeerConnection', FakePC);
  vi.stubGlobal('RTCRtpReceiver', { getCapabilities: () => ({ codecs: [{ mimeType: 'video/VP8' }, { mimeType: 'video/H264', sdpFmtpLine: 'packetization-mode=1;profile-level-id=640028' }] }) });
  vi.stubGlobal('MediaStream', class { constructor(public tracks: unknown[] = []) {} addTrack(t: unknown) { this.tracks.push(t); } });
  vi.stubGlobal('location', new URL('https://cam.test/grid/'));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('live view links', () => {
  it('reads a token, with or without one camera, and nothing else', () => {
    expect(parseLink('#' + TOKEN)).toEqual({ token: TOKEN, streams: [] });
    expect(parseLink(`#${TOKEN}/${STREAM}`)).toEqual({ token: TOKEN, streams: [STREAM] });
    expect(parseLink(`#${TOKEN}/watched`)).toEqual({ token: TOKEN, streams: [], watched: true });
    expect(parseLink(`#${TOKEN}/auto`)).toEqual({ token: TOKEN, streams: [], watched: true, auto: true });
    for (const bad of ['', '#', '#short', `#${TOKEN}x`, `#${TOKEN}/`, `#${TOKEN}/ABC`, `#${TOKEN}/${STREAM}/x`, `#${TOKEN}/${STREAM},`, `#${TOKEN}/${Array(7).fill(STREAM)}`, TOKEN]) expect(parseLink(bad), bad).toBeNull();
  });
});

describe('holding the picture back a little', () => {
  /** Two looks a second, 60 packets each, of which so many went missing at first. */
  const line = () => { const hold = createHold(); let received = 0, missing = 0, at = 0; return (seconds: number, lost: number) => { let ms = 0; for (let i = 0; i < seconds * 2; i++) ms = hold({ received: received += 60, missing: missing += lost, at: at += 500 }); return ms; }; };
  it('starts within seconds on a network that loses packets, and ends once it was good for a minute', () => {
    const on = line();
    expect(on(20, 0)).toBe(0);
    expect(on(6, 3)).toBe(HOLD_MS);
    expect(on(50, 0)).toBe(HOLD_MS);
    expect(on(20, 0)).toBe(0);
  });
  it('leaves a good network alone, and one that loses a packet now and then', () => { expect(line()(120, 0)).toBe(0); expect(line()(120, .5)).toBe(0); });
  it('says nothing until there is something to go by', () => { const hold = createHold(); for (let i = 0; i < 40; i++) expect(hold({ received: 0, missing: 0, at: i * 500 })).toBe(0); });
});

describe('choosing a way', () => {
  /** Runs the router against ways that lose this share of the packets. Gives the ways taken, in order. */
  const drive = (loss: Record<string, number>, { start = '', seconds = 120, stuck = [] as string[], routes = ['', 'relay', 'tcp'] } = {}) => {
    const r = createRouter(routes, start), taken: string[] = [];
    let received = 0, missing = 0;
    for (let at = 0; at < seconds * 1000; at += 500) {
      received += 60; missing += 60 * loss[r.route]!;
      let to = r.look({ received, missing, rtt: .05, at });
      while (to !== undefined) { if (stuck.includes(to)) { to = r.stuck(to, at); continue; } r.moved(to); taken.push(to); to = undefined; }
    }
    return taken;
  };
  it('stays with a way that works', () => expect(drive({ '': .01, relay: 0, tcp: 0 })).toEqual([]));
  it('takes the first good one', () => expect(drive({ '': .08, relay: 0, tcp: 0 })).toEqual(['relay']));
  it('goes on to TCP if the relay is no better', () => expect(drive({ '': .08, relay: .08, tcp: 0 })).toEqual(['relay', 'tcp']));
  it('comes back if nothing is better, and then waits', () => expect(drive({ '': .08, relay: .08, tcp: .2 })).toEqual(['relay', 'tcp', '']));
  it('passes over a way that doesn’t connect', () => expect(drive({ '': .08, relay: 0, tcp: 0 }, { stuck: ['relay'] })).toEqual(['tcp']));
  it('stays when even the way back doesn’t connect', () => { const all = drive({ '': .08, relay: .08, tcp: .2 }, { seconds: 600, stuck: ['tcp', ''] }); expect(all).toEqual(['relay']); });
  it('judges nothing while it changes', () => { const r = createRouter(['', 'relay']); let n = 0; for (let at = 0; at < 100_000; at += 500) if (r.look({ received: at, missing: at * .1, at }) !== undefined) n++; expect(n).toBe(1); });
  it('stays if no other connects', () => expect(drive({ '': .08, relay: 0, tcp: 0 }, { stuck: ['relay', 'tcp'] })).toEqual([]));
  it('leaves a remembered way that has gone bad', () => expect(drive({ '': 0, relay: .1, tcp: 0 }, { start: 'relay' })).toEqual(['']));
  it('tries again later, and less and less often', () => {
    const all = drive({ '': .08, relay: .08, tcp: .08 }, { seconds: 3600 });
    expect(all.length).toBeGreaterThan(6); expect(all.length).toBeLessThan(20);
  });
  it('knows no direct way when addresses are hidden', () => expect(drive({ '': .08, tcp: 0 }, { routes: ['', 'tcp'], start: 'relay' })).toEqual(['tcp']));
  it('needs some seconds of packets to judge', () => { const r = createRouter(['', 'relay']); for (let at = 0; at < 60_000; at += WINDOW_MS) expect(r.look({ received: 0, missing: 0, at })).toBeUndefined(); });
  it('remembers the best way for half a day, and lives without storage', () => {
    const saved = new Map<string, string>(); let now = 0;
    const m = createMemory({ getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => { saved.set(k, v); }, removeItem: (k: string) => { saved.delete(k); } }, () => now);
    m.set(STREAM, 'relay'); expect(m.get(STREAM)).toBe('relay'); expect(m.get('other')).toBe('');
    now = 13 * 3600_000; expect(m.get(STREAM)).toBe('');
    m.set(STREAM, ''); expect(saved.size).toBe(0);
    const none = createMemory(undefined); none.set(STREAM, 'relay'); expect(none.get(STREAM)).toBe('');
  });
});

describe('first frame', () => {
  it('waits for a presented frame, but never longer than a second', async () => {
    let present!: () => void;
    const settled = (v: object) => { const s = { done: false }; firstFrame(v).then(() => { s.done = true; }); return s; };
    const shown = settled({ requestVideoFrameCallback: (fn: () => void) => { present = fn; } });
    await flush(); expect(shown.done).toBe(false);
    present(); await flush(); expect(shown.done).toBe(true);
    const hidden = settled({ requestVideoFrameCallback: () => {} });   // a hidden page presents nothing
    await vi.advanceTimersByTimeAsync(999); expect(hidden.done).toBe(false);
    await vi.advanceTimersByTimeAsync(1); expect(hidden.done).toBe(true);
    const old = settled({}); await flush(); expect(old.done).toBe(true);
  });
});

describe('looking for ways to connect', () => {
  const looking = () => { const pc = new FakePC({}), s = { done: false }; pc.iceGatheringState = 'gathering'; iceGathered(pc).then(() => { s.done = true; }); return { pc, s }; };
  const found = (pc: FakePC, type: string) => { pc.localDescription.sdp += `\r\na=candidate:1 1 udp 1 203.0.113.7 5 typ ${type}`; for (const fn of pc.gathering) fn(); };
  it('waits for the relay on a slow network, and only briefly after it', async () => {
    const { pc, s } = looking();
    found(pc, 'srflx');
    await vi.advanceTimersByTimeAsync(3000); expect(s.done).toBe(false);
    found(pc, 'relay');
    await vi.advanceTimersByTimeAsync(299); expect(s.done).toBe(false);
    await vi.advanceTimersByTimeAsync(1); expect(s.done).toBe(true);
    expect(pc.gathering.size).toBe(0);
  });
  it('goes on without a relay after 5 s, or at once when there is nothing left to find', async () => {
    const { s } = looking();
    await vi.advanceTimersByTimeAsync(4999); expect(s.done).toBe(false);
    await vi.advanceTimersByTimeAsync(1); expect(s.done).toBe(true);
    const all = looking(); all.pc.iceGatheringState = 'complete'; for (const fn of all.pc.gathering) fn();
    await flush(); expect(all.s.done).toBe(true);
  });
});

describe('watch', () => {
  const url = `/api/direct/${STREAM}`, session = `https://cam.test${url}/123`;
  const video = () => ({ srcObject: null as unknown });
  const answer = (status = 201, location = `${url}/123`) => ({ status, headers: new Headers({ location }), text: async () => 'v=0 answer' });
  let deletes: string[], posts: any[];
  function serve(reply: () => unknown) {
    deletes = []; posts = [];
    vi.stubGlobal('fetch', async (u: string, o: any) => {
      if (o.method === 'DELETE') { deletes.push(u); expect(o).toMatchObject({ keepalive: true, headers: { authorization: 'Bearer ' + TOKEN } }); return { status: 200 }; }
      if (o.method === 'PATCH') return { status: 409 };
      posts.push([u, o]);
      return reply();
    });
  }
  const start = (o: object = {}) => {
    const el = video(), onFail = vi.fn();
    const p = watch({ url, token: TOKEN, ice: ICE, video: el, onFail, ...o });
    p.catch(() => {});
    return { p, el, onFail };
  };

  it.each([404, 503, 504])('preserves HTTP %i after offer cleanup', async status => {
    serve(() => answer(status));
    await expect(start().p).rejects.toMatchObject({ status });
    expect(pcs[0]!.connectionState).toBe('closed');
    expect(deletes).toEqual([]);
  });
  it('identifies a genuine cancellation separately', async () => {
    serve(() => new Promise(() => {}));
    const stop = new AbortController(), { p } = start({ signal: stop.signal });
    await flush(); stop.abort();
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
  });
  it('forgets a failed preference and limits retries to the current policy', async () => {
    const router = createRouter(['', 'tcp'], 'tcp');
    serve(() => answer(504));
    await expect(start({ route: router.route, router, ice: ICE.slice(1) }).p).rejects.toThrow();
    expect(router.route).toBe('');
    expect(waysFor(ICE.slice(0, 1))).toEqual(['']);
    expect(waysFor(ICE.slice(1))).not.toContain('relay');
    router.reset('relay');
    expect(router.route).toBe('');
  });
  it('never negotiates a relay with STUN only, even for a stale TCP route', async () => {
    serve(() => ({ ...answer(), text: async () => 'v=0\r\na=candidate:1 1 UDP 1 192.0.2.1 1234 typ relay\r\n' }));
    const { p } = start({ ice: ICE.slice(0, 1), route: 'tcp' });
    await flush();
    expect(pcs[0]!.config).toEqual({ iceServers: ICE.slice(0, 1), iceTransportPolicy: 'all' });
    expect(posts[0][0]).toBe(url);
    await expect(p).rejects.toMatchObject({ name: 'DirectPathError' });
    expect(deletes).toEqual([session]);
  });
  it('counts a decoded frame and decoded audio samples on the same view, and expires stale media', async () => {
    serve(answer);
    const samples: any[] = [], { p } = start({ onMetrics: (v: unknown) => samples.push(v) });
    await flush();
    const pc = pcs[0]!, rx = pc.transceivers[0].receiver;
    let video = 1, audio = 0;
    rx.getStats = async () => new Map(Object.entries({
      v: { type: 'inbound-rtp', kind: 'video', framesDecoded: video, packetsReceived: 100 + video * 90, packetsLost: video * 10, nackCount: 0 },
      a: { type: 'inbound-rtp', kind: 'audio', totalSamplesReceived: audio, concealedSamples: 10, packetsReceived: 30 },
      t: { type: 'transport', selectedCandidatePairId: 'selected', packetsReceived: 100 + video * 90 },
      selected: { type: 'candidate-pair', id: 'selected', localCandidateId: 'l', remoteCandidateId: 'r' },
      l: { candidateType: 'host', address: 'do not retain' }, r: { candidateType: 'srflx' }
    }));
    pc.connectionState = 'connected';
    await vi.advanceTimersByTimeAsync(500);
    expect(samples.at(-1)).toMatchObject({ route: 'Direct', firstFrameMs: 500, ready: false });
    video++; audio = 10;
    await vi.advanceTimersByTimeAsync(500);
    expect(samples.at(-1)).toMatchObject({ ready: false, loss: .1 });
    video++; audio = 30;
    await vi.advanceTimersByTimeAsync(500);
    expect(samples.at(-1)).toMatchObject({ ready: true, stalls: 0, firstFrameMs: 500 });
    expect(JSON.stringify(samples)).not.toContain('do not retain');
    await vi.advanceTimersByTimeAsync(2000);
    expect(samples.at(-1)).toMatchObject({ ready: false, stalls: 1 });
    (await p).close();
  });
  it('holds the picture back only while packets go missing', async () => {
    serve(answer);
    const { p } = start();
    await flush();
    const pc = pcs[0]!, camera = pc.transceivers[0].receiver;
    pc.connectionState = 'connected';
    const pass = async (seconds: number, lost: number) => { for (let i = 0; i < seconds * 2; i++) { pc.frames += 15; pc.packets += 60; pc.missing += lost; await vi.advanceTimersByTimeAsync(500); } };
    await pass(10, 0); expect(camera.jitterBufferTarget).toBeUndefined();
    await pass(10, 5); expect(camera.jitterBufferTarget).toBe(HOLD_MS);
    await pass(80, 0); expect(camera.jitterBufferTarget).toBeNull();
    (await p).close();
  });
  /** Connected and playing. `run` lets some seconds pass: frames and packets come, or don't. */
  async function playing(o: object = {}) {
    let patch: () => unknown = () => ({ status: 200, text: async () => 'v=0 again' });
    const patches: string[] = [];
    serve(answer);
    const plain = fetch;
    vi.stubGlobal('fetch', async (u: string, i: any) => i.method === 'PATCH' ? (patches.push(u.replace(session, '')), patch()) : plain(u, i));
    const s = start(o);
    await flush();
    const pc = pcs.at(-1)!;
    pc.connectionState = 'connected'; pc.localDescription.sdp = 'v=0 local\r\na=candidate:1 1 udp 1 203.0.113.7 5 typ relay';
    const run = async (seconds: number, { lost = 0, dead = false } = {}) => { for (let i = 0; i < seconds * 2; i++) { if (!dead) { pc.frames += 15; pc.packets += 60; pc.missing += typeof lost === 'function' ? (lost as () => number)() : lost; } await vi.advanceTimersByTimeAsync(500); } };
    await run(2); await s.p;
    return { ...s, pc, patches, run, refuse: (status: number) => { patch = () => ({ status }); } };
  }
  it('asks for another way when this one loses packets, once, and goes on until it is there', async () => {
    const onRoute = vi.fn(), router = createRouter(['', 'relay']), { patches, run, onFail } = await playing({ onRoute, router });
    await run(60, { lost: 5 });
    expect(onRoute.mock.calls).toEqual([['relay']]);
    expect(patches).toEqual([]);
    expect(onFail).not.toHaveBeenCalled();
  });
  it('leaves a good way alone', async () => { const onRoute = vi.fn(), { patches, run } = await playing({ onRoute, router: createRouter(['', 'relay']) }); await run(120); expect(patches).toEqual([]); expect(onRoute).not.toHaveBeenCalled(); });
  it('takes the way it is told, and says which view it takes over from', async () => {
    const { p, pc } = await playing({ route: 'relay', instead: 'old' });
    expect((await p as any).id).toBe('123');
    expect(posts[0][0]).toBe(url + '?route=relay&instead=old');
    expect(pc.config).toEqual({ iceServers: ICE, iceTransportPolicy: 'relay' });
  });
  it('looks for another way as soon as nothing comes, and keeps the connection if there is one', async () => {
    const { patches, run, onFail } = await playing();
    await run(2, { dead: true });
    expect(patches).toEqual(['']);
    await run(10);
    expect(onFail).not.toHaveBeenCalled();
    expect(pcs).toHaveLength(1);
  });
  it('gives up on a connection that stays silent, and leaves its last frame up', async () => {
    const { run, onFail, el } = await playing();
    await run(12, { dead: true });
    expect(onFail).toHaveBeenCalledTimes(1);
    expect(onFail.mock.calls[0]![0]).toMatchObject({ held: true });
    expect(deletes).toEqual([session]);
    expect(el.srcObject).toBeDefined();
  });
  it('never asks a player’s page again that doesn’t know how', async () => {
    let small = false;
    const { patches, run, refuse, pc } = await playing({ small: () => small });
    refuse(409); small = true;
    await run(60);
    expect(patches).toHaveLength(1);
    expect(pc.restarts).toBe(0);
  });
  it('asks for a small picture for a small tile, and for the whole one when that changes', async () => {
    let small = true;
    const { patches, run, pc } = await playing({ small: () => small });
    expect(posts[0][0]).toBe(url + '?small=1');
    await run(6); expect(patches).toEqual([]);
    small = false; await run(1); expect(patches).toEqual(['']);
    expect(pc.restarts).toBe(0);
  });
  it('offers to receive one video and one mic, plays, and ends its session on close', async () => {
    serve(answer);
    const { p, el, onFail } = start();
    await flush();
    const pc = pcs[0]!;
    expect(pc.config).toEqual({ iceServers: ICE, iceTransportPolicy: 'all' });
    expect(pc.transceivers.map(t => t.direction)).toEqual(['recvonly', 'recvonly']);
    expect(pc.transceivers[0].setCodecPreferences.mock.calls[0][0][0].mimeType).toBe('video/H264');
    expect(posts[0]).toMatchObject([url, { headers: { authorization: 'Bearer ' + TOKEN, 'content-type': 'application/sdp' }, body: 'v=0 local' }]);
    pc.ontrack!({ track: 'camera' });
    const playing = el.srcObject;
    pc.ontrack!({ track: 'mic' });
    expect(el.srcObject).toBe(playing);   // one stream, so that sound and picture stay together
    expect((el.srcObject as any).tracks).toEqual(['camera', 'mic']);
    pc.connectionState = 'connected'; pc.frames = 1;
    await vi.advanceTimersByTimeAsync(1000);
    const view = await p;
    expect(deletes).toEqual([]);
    view.close(); view.close();
    expect(deletes).toEqual([session]);
    expect(pc.connectionState).toBe('closed');
    expect(el.srcObject).toBeNull();
    expect(onFail).not.toHaveBeenCalled();
  });
  it('rejects when refused, and never deletes a Location that is not its own session', async () => {
    serve(() => answer(503));
    await expect(start().p).rejects.toThrow();
    for (const location of ['https://evil.test' + url + '/1', '/api/logout', '']) {
      serve(() => answer(201, location));
      await expect(start().p).rejects.toThrow();
      expect(deletes).toEqual([]);
    }
    expect(pcs.every(pc => pc.connectionState === 'closed')).toBe(true);
  });
  it('rejects after 15 s without a frame and ends the session', async () => {
    serve(answer);
    const { p } = start(), failed = vi.fn();
    p.catch(failed);
    await vi.advanceTimersByTimeAsync(14_000);
    expect(failed).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1600);
    expect(failed).toHaveBeenCalledOnce();
    expect(deletes).toEqual([session]);
  });
  it('gives the connection its 15 s from the answer, however long the player took', async () => {
    const late = deferred<unknown>();
    serve(() => late.promise);
    const { p } = start(), failed = vi.fn();
    p.catch(failed);
    await vi.advanceTimersByTimeAsync(10_000);            // the server allows the player this long, then says 504
    expect(failed).not.toHaveBeenCalled();
    late.resolve(answer());
    await vi.advanceTimersByTimeAsync(14_000);
    expect(failed).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1600);
    expect(failed).toHaveBeenCalledOnce();
    // No answer and no error either: the server is out of reach.
    serve(() => new Promise(() => {}));
    const lost = vi.fn();
    start().p.catch(lost);
    await vi.advanceTimersByTimeAsync(15_600);
    expect(lost).toHaveBeenCalledOnce();
    expect(posts[0][1].signal.aborted).toBe(true);
  });
  it('uses only the relay when the server lists no STUN, which is how it says that addresses are hidden', async () => {
    serve(answer);
    start({ ice: ICE.slice(1) });
    expect(pcs[0]!.config).toEqual({ iceServers: ICE.slice(1), iceTransportPolicy: 'relay' });
  });

  it('without another way, fails once after 5 s without a new frame, or 3 s disconnected, or at once when the connection fails or the other side hangs up', async () => {
    for (const [ms, stop] of [[5000, () => {}], [3000, (pc: FakePC) => { pc.connectionState = 'disconnected'; }], [0, (pc: FakePC) => { pc.connectionState = 'failed'; }], [0, (pc: FakePC) => { pc.transceivers[0].receiver.transport.state = 'closed'; }]] as [number, (pc: FakePC) => void][]) {
      serve(answer);
      const { p, onFail } = start(), pc = pcs.at(-1)!;
      pc.localDescription.sdp += '\r\na=candidate:1 1 udp 1 203.0.113.7 5 typ relay';
      const beat = setInterval(() => { pc.frames++; pc.packets++; }, 100);
      await vi.advanceTimersByTimeAsync(20_000);
      await p;
      expect(onFail).not.toHaveBeenCalled();
      stop(pc);
      if (ms === 5000) clearInterval(beat);
      if (ms) await vi.advanceTimersByTimeAsync(ms - 600);
      expect(onFail).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(ms ? 1700 : 1100);
      expect(onFail).toHaveBeenCalledOnce();
      expect(deletes).toEqual([session]);
      clearInterval(beat);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(onFail).toHaveBeenCalledOnce();
    }
  });
  it('leaves nothing behind when aborted, even if the answer comes later', async () => {
    const late = deferred<unknown>();
    serve(() => late.promise);
    const stop = new AbortController();
    const { p, onFail } = start({ signal: stop.signal });
    await flush();
    expect(posts[0][1].signal.aborted).toBe(false);
    stop.abort();
    expect(posts[0][1].signal.aborted).toBe(true);   // frees the slot of an offer nobody has answered
    await expect(p).rejects.toThrow();
    expect(pcs[0]!.connectionState).toBe('closed');
    expect(deletes).toEqual([]);
    late.resolve(answer());
    await flush();
    expect(deletes).toEqual([session]);
    expect(onFail).not.toHaveBeenCalled();
    // Aborted before it began.
    serve(answer);
    await expect(start({ signal: stop.signal }).p).rejects.toThrow();
    expect(posts).toEqual([]);
    expect(pcs.every(pc => pc.connectionState === 'closed')).toBe(true);
  });
  it('an abort while playing ends the view quietly', async () => {
    serve(answer);
    const stop = new AbortController(), { p, onFail } = start({ signal: stop.signal });
    await flush();
    pcs[0]!.frames = 1;
    await vi.advanceTimersByTimeAsync(1000);
    await p;
    stop.abort();
    expect(deletes).toEqual([session]);
    expect(onFail).not.toHaveBeenCalled();
  });
});

describe('sharer', () => {
  type Poll = { token: string; tab: string; start: boolean; have: string[]; stop?: boolean };
  /** Every poll waits in `held` until the test answers it, unless `reply` is set. */
  let polls: Poll[], answers: any[], stops: Poll[], held: { reply(status: number, body?: object): Promise<void>; drop(): Promise<void>; signal: AbortSignal }[];
  let down = false, answerStatus = 204;
  const events = () => ({ onViews: vi.fn(), onBlocked: vi.fn(), onEnd: vi.fn(), onOnline: vi.fn() });
  let ev: ReturnType<typeof events>, camera: unknown, tuned: unknown[], sizes: boolean[];
  const res = (status: number, body?: object) => ({ ok: status < 300, status, headers: new Headers(body ? { 'content-type': 'application/json' } : {}), json: async () => body });
  const state = (offers: string[] = [], keep = offers) => ({ offers: offers.map(id => ({ id, sdp: 'v=0 ' + id })), keep, ice: ICE });
  const make = (limit = 4) => createSharer({ token: TOKEN, limit, track: () => camera, tune: async (s: unknown, small: boolean) => { tuned.push(s); sizes.push(small); }, ...ev });
  const last = () => held.at(-1)!;

  beforeEach(() => {
    polls = []; answers = []; stops = []; held = []; down = false; answerStatus = 204; ev = events(); camera = 'front'; tuned = []; sizes = [];
    vi.stubGlobal('fetch', (path: string, o: any) => {
      const body = JSON.parse(o.body);
      if (down) return Promise.reject(new TypeError('offline'));
      if (path.endsWith('/answer')) { answers.push(body); return Promise.resolve(res(answerStatus)); }
      if (body.stop) { stops.push(body); expect(o.keepalive).toBe(true); return Promise.resolve(res(200, state())); }
      polls.push(body);
      const d = deferred<any>();
      o.signal.addEventListener('abort', () => d.reject(new Error('aborted')));
      held.push({ signal: o.signal, reply: async (status, b) => { d.resolve(res(status, b)); await flush(); }, drop: async () => { d.reject(new TypeError('network')); await flush(); } });
      return d.promise;
    });
  });

  it('answers an offer with the camera and lists it from the very next poll', async () => {
    const s = make();
    s.start(); await flush();
    expect(polls[0]).toMatchObject({ token: TOKEN, start: true });
    await last().reply(200, state(['a']));
    expect(polls).toHaveLength(2);
    expect(polls[1]).toMatchObject({ start: false, have: ['a'], tab: polls[0]!.tab });
    expect(answers).toEqual([{ token: TOKEN, id: 'a', sdp: 'v=0 local' }]);
    expect(pcs[0]!.config).toEqual({ iceServers: ICE, iceTransportPolicy: 'all' });
    const tr = pcs[0]!.transceivers[0];
    expect(tr.direction).toBe('sendonly');
    expect(tr.sender.track).toBe('front');
    expect(tuned).toContain(tr.sender);
    expect(s.senders()).toEqual([tr.sender]);
    pcs[0]!.become('connected');
    expect(ev.onViews).toHaveBeenLastCalledWith(1);
  });
  it('sends the mic with the picture, and opens the way for one that comes later', async () => {
    let mic: unknown = null;
    const s = createSharer({ token: TOKEN, limit: 4, track: () => camera, voice: () => mic, tune: async () => {}, ...ev });
    s.start(); await flush();
    await last().reply(200, state(['a mic', 'b']));
    const [video, audio] = pcs[0]!.transceivers;
    expect(audio.direction).toBe('sendonly');
    expect(audio.sender.track).toBeNull();
    expect(audio.sender.limits.encodings[0].maxBitrate).toBeLessThanOrEqual(48_000);
    expect(audio.sender.streams[0]).toBe(video.sender.streams[0]);
    expect(s.voices()).toEqual([audio.sender]);      // not the old viewer, which didn't ask for sound
    expect(s.senders()).toEqual([video.sender, pcs[1]!.transceivers[0].sender]);
    mic = 'headset';
    await last().reply(200, state(['c mic'], ['a mic', 'b', 'c mic']));
    expect(pcs[2]!.transceivers[1].sender.track).toBe('headset');
  });
  it('tells a VPN from a missing check', async () => {
    const s = make();
    s.start(); await flush(); await last().reply(403, { error: 'x', vpn: { country: 'SG' } }); expect(ev.onEnd).toHaveBeenLastCalledWith('vpn', { country: 'SG' });
    s.start(); await flush(); await last().reply(403, { error: 'x' }); expect(ev.onEnd).toHaveBeenLastCalledWith('check', undefined);
  });
  it('closes a view that is absent from keep, and one whose connection fails', async () => {
    const s = make();
    s.start(); await flush();
    await last().reply(200, state(['a', 'b', 'c']));
    pcs.forEach(pc => pc.become('connected'));
    await last().reply(200, state([], ['a', 'b']));
    expect(pcs.map(pc => pc.connectionState)).toEqual(['connected', 'connected', 'closed']);
    pcs[0]!.become('failed');
    expect(ev.onViews).toHaveBeenLastCalledWith(1);
    await vi.advanceTimersByTimeAsync(DEAD_MS - 1); expect(pcs[0]!.connectionState).toBe('failed');   // its viewer may bring it back
    await vi.advanceTimersByTimeAsync(1); expect(pcs[0]!.connectionState).toBe('closed');
    await last().reply(200, state([], ['a', 'b']));
    expect(polls.at(-1)!.have).toEqual(['b']);
    expect(s.senders()).toHaveLength(1);
  });
  it('agrees again on a view that is up, by another way and in another size', async () => {
    const s = make();
    s.start(); await flush();
    await last().reply(200, { ...state(), offers: [{ id: 'a', sdp: 'v=0 a', small: true }], keep: ['a'] });
    expect(sizes).toEqual([true]);
    const pc = pcs[0]!;
    pc.become('connected');
    const again = { id: 'a', sdp: 'v=0 b', rev: 1, route: 'relay' };
    await last().reply(200, { ...state(), offers: [again], keep: ['a'] });
    expect(polls.at(-1)!.have).toEqual(['a:1']);
    expect(pcs).toHaveLength(1);
    expect(pc.config).toEqual({ iceServers: ICE, iceTransportPolicy: 'relay' });
    expect(sizes).toEqual([true, false]);
    expect(answers.at(-1)).toEqual({ token: TOKEN, id: 'a', rev: 1, sdp: 'v=0 local' });
    await last().reply(200, { ...state(), offers: [again], keep: ['a'] });   // the same one is answered once
    expect(answers).toHaveLength(2);
    await last().reply(200, { ...state(), offers: [{ id: 'gone', sdp: 'v=0', rev: 3 }], keep: ['a'] });   // a view this page doesn't have
    expect(pcs).toHaveLength(1);
  });
  it('keeps replacement offers within the encoder limit', async () => {
    const s = make(2);
    s.start(); await flush();
    await last().reply(200, state(['a']));
    const offer = (id: string, instead: string, keep: string[]) => ({ ...state(), offers: [{ id, sdp: 'v=0 ' + id, route: 'relay', instead }], keep });
    await last().reply(200, offer('b', 'a', ['a', 'b']));
    expect(answers.at(-1)).toMatchObject({ id: 'b', sdp: 'v=0 local' });
    expect(pcs.at(-1)!.config).toEqual({ iceServers: ICE, iceTransportPolicy: 'relay' });
    expect(s.senders()).toHaveLength(2);
    await last().reply(200, offer('c', 'b', ['a', 'b', 'c']));
    expect(answers.at(-1)).toEqual({ token: TOKEN, id: 'c', refuse: true });
    expect(s.senders()).toHaveLength(2);
  });
  it('refuses past the limit and what it cannot negotiate', async () => {
    const s = make(2);
    s.start(); await flush();
    await last().reply(200, state(['a', 'b', 'c']));
    expect(polls[1]!.have).toEqual(['a', 'b', 'c']);
    expect(answers.find(a => a.id === 'c')).toEqual({ token: TOKEN, id: 'c', refuse: true });
    expect(s.senders()).toHaveLength(2);
    await last().reply(200, state([], ['a']));
    await last().reply(200, state(['broken'], ['a', 'broken']));
    expect(answers.at(-1)).toEqual({ token: TOKEN, id: 'broken', refuse: true });
    await last().reply(200, state([], ['a']));
    expect(polls.at(-1)!.have).toEqual(['a']);
    expect(pcs.filter(pc => pc.connectionState !== 'closed')).toHaveLength(1);
  });
  it('counts a view only while it is connected', async () => {
    const s = make();
    s.start(); await flush();
    await last().reply(200, state(['a']));
    for (const c of ['connecting', 'connected', 'disconnected', 'connected', 'failed']) pcs[0]!.become(c);
    expect(ev.onViews.mock.calls).toEqual([[1], [0], [1], [0]]);
  });
  it('a 503 from a server that is shutting down keeps the views', async () => {
    const s = make();
    s.start(); await flush();
    await last().reply(200, state(['a']));
    pcs[0]!.become('connected');
    await last().reply(503, { error: 'restarting' });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(pcs[0]!.connectionState).toBe('connected');
    expect(polls.at(-1)!.have).toEqual(['a']);
    expect(ev.onEnd).not.toHaveBeenCalled();
  });
  it('uses the camera that is current when it attaches', async () => {
    const s = make();
    s.start(); await flush();
    camera = 'back';
    await last().reply(200, state(['a']));
    expect(pcs[0]!.transceivers[0].sender.track).toBe('back');
  });
  it('lets the server offer again when an answer was not accepted', async () => {
    const s = make();
    s.start(); await flush();
    answerStatus = 429;
    await last().reply(200, state(['a']));
    expect(pcs[0]!.connectionState).toBe('closed');
    await last().reply(200, state([], ['a']));
    expect(polls.at(-1)!.have).toEqual([]);
  });
  it('keeps views through a 59 s outage', async () => {
    const s = make();
    s.start(); await flush();
    await last().reply(200, state(['a']));
    pcs[0]!.become('connected');
    down = true;
    await last().drop();
    expect(ev.onOnline.mock.calls).toEqual([[true], [false]]);
    await vi.advanceTimersByTimeAsync(58_500);
    down = false;
    await vi.advanceTimersByTimeAsync(500);   // the retry at 59 s gets through
    await last().reply(200, state([], ['a']));
    expect(ev.onOnline).toHaveBeenLastCalledWith(true);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(pcs[0]!.connectionState).toBe('connected');
  });
  it('closes them after 60 s, also when a request hangs, and recovers later', async () => {
    const s = make();
    s.start(); await flush();
    await last().reply(200, state(['a']));
    pcs[0]!.become('connected');
    await vi.advanceTimersByTimeAsync(14_000);
    expect(last().signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(2000);
    expect(held[1]!.signal.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(GRACE_MS - 16_000);
    expect(pcs[0]!.connectionState).toBe('closed');
    expect(ev.onViews).toHaveBeenLastCalledWith(0);
    await vi.advanceTimersByTimeAsync(20_000);
    await last().reply(200, state());
    expect(polls.at(-1)).toMatchObject({ have: [], start: false });
    expect(ev.onEnd).not.toHaveBeenCalled();
  });
  it('retries with backoff and keeps claiming the link until one poll succeeds', async () => {
    const s = make();
    s.start(); await flush();
    for (const [i, wait] of [1000, 2000, 4000, 4000].entries()) {
      if (i % 2) await last().reply(502); else await last().drop();
      await vi.advanceTimersByTimeAsync(wait - 1);
      expect(polls).toHaveLength(i + 1);
      await vi.advanceTimersByTimeAsync(1);
      expect(polls).toHaveLength(i + 2);
    }
    expect(polls.every(p => p.start)).toBe(true);
    await last().reply(200, state());
    expect(polls.at(-1)!.start).toBe(false);
    s.stop();
    s.start(); await flush();
    expect(polls.at(-1)!.start).toBe(true);
  });
  it('asks again at once when the page comes back to the front, without calling itself offline', async () => {
    const online: boolean[] = [];
    let polls = 0;
    vi.stubGlobal('fetch', (_u: string, o: any) => ++polls === 1
      ? Promise.resolve({ ok: true, status: 200, headers: new Headers({ 'content-type': 'application/json' }), json: async () => ({ offers: [], keep: [], ice: ICE }) })
      : new Promise((_, no) => o.signal.addEventListener('abort', () => no(new Error('aborted')))));
    const s = createSharer({ token: TOKEN, limit: 4, track: () => null, tune: async () => {}, onOnline: (up: boolean) => online.push(up), onEnd: () => {} });
    s.start(); await flush();
    expect(polls).toBe(2);
    s.wake(); await flush();
    expect(polls).toBe(3);
    expect(online).toEqual([true]);
    s.stop();
  });
  it('waits 2 s after a 429', async () => {
    const s = make();
    s.start(); await flush();
    await last().reply(429, { error: 'slow down' });
    await vi.advanceTimersByTimeAsync(1999);
    expect(polls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(polls).toHaveLength(2);
    expect(polls[1]!.start).toBe(true);
  });
  it.each([[404, 'revoked'], [409, 'replaced']])('ends for good on %i', async (status, why) => {
    const s = make();
    s.start(); await flush();
    await last().reply(200, state(['a']));
    const n = polls.length;
    await last().reply(status, { error: 'x' });
    expect(ev.onEnd.mock.calls.map((c: any[]) => c[0])).toEqual([why]);
    expect(pcs[0]!.connectionState).toBe('closed');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(polls).toHaveLength(n);
  });
  it('says when a viewer could not be reached, but not when one just closed their page', async () => {
    const s = make();
    s.start(); await flush();
    await last().reply(200, state(['a', 'b', 'c']));
    pcs[1]!.become('connected');
    await vi.advanceTimersByTimeAsync(2000);
    await last().reply(200, state([], ['a', 'b']));      // c left before it could have connected
    await vi.advanceTimersByTimeAsync(4000);
    await last().reply(200, state([], ['a']));           // b had connected
    expect(ev.onBlocked).not.toHaveBeenCalled();
    await last().reply(200, state());                    // a gave up after 6 s without a connection
    expect(ev.onBlocked).toHaveBeenCalledOnce();
    await last().reply(200, state(['d']));
    pcs.at(-1)!.become('failed');
    expect(ev.onBlocked).toHaveBeenCalledTimes(2);
    s.stop();
    expect(ev.onBlocked).toHaveBeenCalledTimes(2);
  });
  it('the first poll is one the server answers without holding it', async () => {
    make().start(); await flush();
    const answered = vi.fn();
    createDirect().poll({ stream: STREAM, player: 'p', tab: polls[0]!.tab, start: polls[0]!.start, have: polls[0]!.have }).then(answered);
    await flush();
    expect(answered).toHaveBeenCalledWith({ offers: [], keep: [] });
  });
  it('stop ends the views and the poll and tells the server', async () => {
    const s = make();
    s.start(); await flush();
    await last().reply(200, state(['a']));
    s.stop();
    expect(last().signal.aborted).toBe(true);
    expect(pcs[0]!.connectionState).toBe('closed');
    expect(s.senders()).toEqual([]);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(stops).toEqual([{ token: TOKEN, tab: polls[0]!.tab, stop: true }]);
    expect(polls).toHaveLength(2);
    s.stop();
    expect(stops).toHaveLength(1);
  });
});
