import { describe, expect, it } from 'vitest';
// @ts-ignore browser JS
import { outgoing, selectedPath, trackUpload, packetDelta } from '../public/transport.js';

const report = (bytes: number, timestamp: number, type: string | undefined, kind = 'video') => new Map<string, any>([
  ['out', { type: 'outbound-rtp', kind, bytesSent: bytes, timestamp, ssrc: 10 }],
  ['rtcp', { type: 'remote-inbound-rtp', kind, fractionLost: .02 }],
  ['t', { type: 'transport', selectedCandidatePairId: 'pair' }],
  ['pair', { type: 'candidate-pair', localCandidateId: 'l', remoteCandidateId: 'r', currentRoundTripTime: .2 }],
  ['r', { candidateType: type }], ['l', { candidateType: 'host' }],
  ['old', { type: 'candidate-pair', nominated: true, state: 'succeeded', localCandidateId: 'l', remoteCandidateId: 'other' }],
  ['other', { candidateType: 'relay' }],
]);

describe('WebRTC measurements', () => {
  it('counts only connected tracks when sampling the live sharer', async () => {
    const sum = trackUpload();
    let at = 1;
    const sender = (rate: number, kind: string, state = 'connected') => ({
      track: {}, transport: { state }, getStats: async () => report(rate * at, 1000 * at, 'host', kind),
    });
    const primary = sender(120000, 'video'), other = sender(20000, 'video'), audio = sender(4000, 'audio');
    const sharer = { senders: () => [primary, other, sender(50000, 'video', 'connecting')], voices: () => [audio] };
    expect((await outgoing(sharer, primary, sum)).kbps).toBeNull();
    at++;
    expect((await outgoing(sharer, primary, sum)).kbps).toBe(1152);
  });
  it('uses the selected pair of every transport and does not infer a route from a nomination', () => {
    const r = report(100, 100, 'srflx');
    expect(selectedPath(r).route).toBe('Direct');
    r.set('two', { type: 'transport', selectedCandidatePairId: 'old' });
    expect(selectedPath(r).route).toBe('Relayed');
    r.delete('two'); r.delete('r');
    expect(selectedPath(r).route).toBe('Unknown');
    r.delete('t');
    expect(selectedPath(r).route).toBe('Unknown');
  });
  it('uses received and lost packet deltas, keeping resets and late arrivals out of loss', () => {
    const base = { packetsReceived: 100, packetsLost: 12, ssrc: 7 };
    expect(packetDelta(base, { ...base, packetsReceived: 190, packetsLost: 22 })).toMatchObject({ loss: .1 });
    expect(packetDelta(base, { ...base, packetsReceived: 200, packetsLost: -1 })).toMatchObject({ loss: 0 });
    expect(packetDelta(base, { ...base, packetsReceived: 5 })).toBeNull();
    expect(packetDelta(base, { ...base, packetsReceived: 200, ssrc: 8 })).toBeNull();
  });
  it('sums simultaneous video and audio senders and never presents a partial upload as a total', () => {
    const sum = trackUpload(), a = {}, b = {}, c = {};
    const sample = (i: number) => sum([
      { sender: a, stats: report(150000 * i, 1000 * i, 'host') },
      { sender: b, stats: report(45000 * i, 1000 * i, 'relay') },
      { sender: c, stats: report(5000 * i, 1000 * i, 'host', 'audio') },
    ]);
    expect(sample(1).kbps).toBeNull();
    expect(sample(2)).toMatchObject({ kbps: 1600, relay: true, loss: .02 });
    expect(sum([{ sender: a, stats: report(450000, 3000, undefined) }])).toMatchObject({ kbps: 1200, relay: undefined });
    expect(sum([{ sender: a, stats: report(45, 4000, 'host') }])).toMatchObject({ kbps: null, relay: false });
  });
});
