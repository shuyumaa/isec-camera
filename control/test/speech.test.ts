import { describe, expect, it } from 'vitest';
import { createSpeech, level } from '../public/speech.js';

/** Runs loudness values 100 ms apart. */
const run = (values: number[], speech = createSpeech()) => values.map((v, i) => Number(speech(v, 1000 + i * 100))).join('');

describe('who is speaking', () => {
  it('starts after a moment and lasts through the pauses between words', () => {
    expect(run([0, .1, .1, .1, 0, 0, .1, 0, 0, 0])).toBe('0001111111');
    expect(run([.1, .1, .1, 0, 0, 0, 0, 0, 0, 0])).toBe('0011111100');
  });
  it('ignores a key press and quiet noise', () => {
    expect(run([0, .3, 0, 0, 0, .3, 0, 0, 0, .3, 0])).toBe('00000000000');
    expect(run(Array(9).fill(.01))).toBe('000000000');
  });
  it('doesn’t trust a value that no longer changes', () => {
    const source = { rtpTimestamp: 1, audioLevel: .4 };
    const pc = { getReceivers: () => [{ track: { kind: 'video' } }, { track: { kind: 'audio' }, getSynchronizationSources: () => [source] }] } as any;
    expect(level(pc, 0)).toBe(.4); expect(level(pc, 200)).toBe(.4); expect(level(pc, 400)).toBe(0);
    source.rtpTimestamp = 2; expect(level(pc, 500)).toBe(.4);
    expect(level({ getReceivers: () => [] } as any, 0)).toBe(0);
  });
});
