import { describe, it, expect } from 'vitest';
import { createHmac } from 'node:crypto';
import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { iceServers, shareTurnSecret, turnSecret } from '../src/turn.js';
import { testConfig } from './helpers.js';

const cfg = testConfig();

describe('relay login', () => {
  const now = Date.UTC(2026, 11, 25, 9, 30), at = (owner: string, t = now) => iceServers(cfg, owner, t)[1]! as { urls: string[]; username: string; credential: string };
  it('is what coturn expects, and runs out within 13 hours', () => {
    const { username, credential, urls } = at('p1');
    expect(urls).toEqual(['turn:cam.example.test:3478?transport=udp', 'turn:cam.example.test:3478?transport=tcp']);
    expect(credential).toBe(createHmac('sha1', turnSecret(cfg)).update(username).digest('base64'));
    const left = Number(username.split(':')[0]) - now / 1000;
    expect(left).toBeGreaterThan(12 * 3600); expect(left).toBeLessThanOrEqual(13 * 3600);
  });
  it('differs per owner without naming them', () => {
    expect(at('player-id').username).not.toBe(at('other').username);
    expect(at('player-id').username).not.toContain('player-id');
  });
  it('shares a key of its own, readable by the relay’s user only', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'turn-')), 'secret');
    shareTurnSecret(cfg, file);
    expect(readFileSync(file, 'utf8')).toBe(turnSecret(cfg));
    expect(turnSecret(cfg)).not.toContain(cfg.dataKey);
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });
});
