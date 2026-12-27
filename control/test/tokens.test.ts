import { describe, it, expect, test } from 'vitest';
import { bearer, newToken, hashToken, verifyToken, newStreamId, isStreamId } from '../src/tokens.js';
import { openDb } from '../src/db.js';

describe('tokens', () => {
  it('newToken returns 43-char base64url token and its sha256 hash', () => {
    const { token, hash } = newToken();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(hash).toBe(hashToken(token));
    expect(newToken().token).not.toBe(token);
  });
  it('verifyToken accepts the right token and rejects others', () => {
    const { token, hash } = newToken();
    expect(verifyToken(token, hash)).toBe(true);
    expect(verifyToken(newToken().token, hash)).toBe(false);
  });
  it('verifyToken rejects malformed input without throwing', () => {
    const { hash } = newToken();
    for (const bad of ['', 'x', 'a'.repeat(5000), '../../etc', 'é'.repeat(43), null as any, undefined as any, 42 as any])
      expect(verifyToken(bad, hash)).toBe(false);
  });
  it('stream ids are 12 lowercase alnum chars', () => {
    const id = newStreamId();
    expect(isStreamId(id)).toBe(true);
    for (const bad of ['../aaaaaaaaaa', 'AAAAAAAAAAAA', 'a'.repeat(13), '', 'aaaaaaaaaaa/']) expect(isStreamId(bad)).toBe(false);
  });
});

describe('db', () => {
  it('creates a player and finds it by token hash; revoked players are not found', () => {
    const db = openDb(':memory:');
    const { token, hash } = newToken();
    const p = db.createPlayer('s1mple', hash);
    expect(db.playerByTokenHash(hashToken(token))?.id).toBe(p.id);
    db.revokePlayer(p.id);
    expect(db.playerByTokenHash(hash)).toBeUndefined();
  });
  it('viewer tokens are scoped to a stream or all, and respect expiry/revocation', () => {
    const db = openDb(':memory:');
    const a = db.createPlayer('a', newToken().hash);
    const t1 = newToken(); const t2 = newToken(); const t3 = newToken();
    db.createViewer('PD main', t1.hash, null, null);
    db.createViewer('PD a', t2.hash, a.stream, null);
    db.createViewer('expired', t3.hash, null, Date.now() - 1000);
    expect(db.viewerAllows(t1.hash, a.stream)).toBe(true);
    expect(db.viewerAllows(t2.hash, a.stream)).toBe(true);
    expect(db.viewerAllows(t2.hash, 'zzzzzzzzzzzz')).toBe(false);
    expect(db.viewerAllows(t3.hash, a.stream)).toBe(false);
  });
});

test('bearer gives the hash of the token in the header, and nothing for what isn’t one', () => {
  const { token, hash } = newToken(), of = (authorization?: string) => bearer({ headers: { authorization } });
  expect(of(`Bearer ${token}`)).toBe(hash);
  for (const bad of [undefined, '', token, `Bearer ${token} `, `Bearer  ${token}`, `bearer ${token}`, 'Bearer short', `Basic ${token}`]) expect(of(bad), String(bad)).toBeUndefined();
});
