import { describe, it, expect } from 'vitest';
import { loadConfig } from '../src/config.js';

const good = { PUBLIC_ORIGIN: 'https://cam.isec.net.cn', HOOK_SECRET: 'a'.repeat(32), READ_PASS: 'b'.repeat(32), DATA_KEY: 'c'.repeat(32) };
describe('loadConfig', () => {
  it('builds config with safe defaults', () => {
    const c = loadConfig(good);
    expect(c.publicOrigin).toBe('https://cam.isec.net.cn');
    expect(c.secureCookies).toBe(true);
    expect(c.mtxRtsp).toBe('rtsp://mediamtx:8554');
  });
  it('refuses short secrets, non-https origins and origins with paths', () => {
    expect(() => loadConfig({ ...good, HOOK_SECRET: 'short' })).toThrow(/HOOK_SECRET/);
    expect(() => loadConfig({ ...good, READ_PASS: undefined })).toThrow(/READ_PASS/);
    expect(() => loadConfig({ ...good, DATA_KEY: 'x' })).toThrow(/DATA_KEY/);
    expect(() => loadConfig({ ...good, PUBLIC_ORIGIN: 'http://cam.isec.net.cn' })).toThrow(/PUBLIC_ORIGIN/);
    expect(() => loadConfig({ ...good, PUBLIC_ORIGIN: 'https://cam.isec.net.cn/x' })).toThrow(/PUBLIC_ORIGIN/);
  });
});
