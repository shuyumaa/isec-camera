import { describe, it, expect } from 'vitest';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { login, ORIGIN, setup, testConfig } from './helpers.js';
import { openDb } from '../src/db.js';
import { makeCtx } from '../src/app.js';
import { newTotpSecret, totpAt } from '../src/auth.js';
import { sealTotpSecrets } from '../src/totp.js';

const stored = (db: ReturnType<typeof openDb>) => (db.raw.prepare('SELECT totp_secret s FROM admins ORDER BY username').all() as { s: string }[]).map(r => r.s);

describe('an admin’s authenticator secret', () => {
  it('is sealed in the database, and still signs them in', async () => {
    const m = await setup();   // an admin from before: in the clear
    expect(stored(m.db)).toEqual([m.secret]);
    sealTotpSecrets(m.ctx);
    const [sealed] = stored(m.db);
    expect(sealed).not.toContain(m.secret);
    sealTotpSecrets(m.ctx);
    expect(stored(m.db)).toEqual([sealed]);   // once is enough
    expect((await login(m.app, m.secret)).res.statusCode).toBe(303);
  });
  it('leaves no copy behind in the files', () => {
    const dir = mkdtempSync(join(tmpdir(), 'totp-')), db = openDb(join(dir, 'x.db')), secret = newTotpSecret();
    db.createAdmin('sean', 'x', secret);
    const inFiles = () => readdirSync(dir).some(f => readFileSync(join(dir, f)).includes(secret));
    expect(inFiles()).toBe(true);
    sealTotpSecrets(makeCtx(db, testConfig()));
    expect(inFiles()).toBe(false);
    db.raw.close(); rmSync(dir, { recursive: true });
  });
  it('is sealed from the start for someone who accepts an invite', async () => {
    const m = await setup(), { cookie, csrf } = await login(m.app, m.secret);
    m.db.setTotpStep(m.db.adminByUsername('sean')!.id, 0);
    const post = (url: string, payload: object, headers: object = {}) => m.app.inject({ method: 'POST', url, headers: { origin: ORIGIN, ...headers }, payload });
    const link = (await post('/api/admins', { username: 'pd-one', code: totpAt(m.secret, Date.now()) }, { cookie, 'x-csrf': csrf })).json().link as string, token = link.split('#')[1];
    const { secret } = (await post('/api/join/open', { token })).json();
    expect((await post('/api/join', { token, password: 'a long password', code: totpAt(secret, Date.now()) })).statusCode).toBe(200);
    expect(stored(m.db)[0]).not.toContain(secret);
  });
  it('that can’t be opened, after DATA_KEY changed, lets nobody in', async () => {
    const m = await setup(); sealTotpSecrets(m.ctx);
    const other = await setup({ dataKey: 'e'.repeat(40) });
    other.db.raw.prepare('UPDATE admins SET totp_secret=?').run(stored(m.db)[0]!);
    for (const secret of [m.secret, '']) expect((await login(other.app, secret)).res.statusCode).toBe(401);
  });
});
