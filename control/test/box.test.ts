import { describe, it, expect } from 'vitest';
import { createBox } from '../src/box.js';
describe('box (AES-256-GCM at-rest encryption)', () => {
  it('round-trips, randomises ciphertext, and rejects tampering or a wrong key', () => {
    const a = createBox('k'.repeat(40)), b = createBox('z'.repeat(40));
    const c1 = a.seal('hello'), c2 = a.seal('hello');
    expect(c1).not.toBe(c2);
    expect(a.open(c1)).toBe('hello');
    expect(a.open(c1.slice(0, -2) + (c1.endsWith('A') ? 'BB' : 'AA'))).toBeNull();
    expect(b.open(c1)).toBeNull();
    expect(a.open('garbage')).toBeNull();
  });
});
