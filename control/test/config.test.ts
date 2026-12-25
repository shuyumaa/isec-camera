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
  it('advertises its own STUN responder unless told otherwise', () => {
    expect(loadConfig(good).stun).toEqual(['stun:cam.isec.net.cn:3478']);
    expect(loadConfig({ ...good, PUBLIC_ORIGIN: 'https://[2001:db8::1]', STUN_URLS: '' }).stun).toEqual(['stun:[2001:db8::1]:3478']);
    expect(loadConfig({ ...good, STUN_URLS: 'stun:a.example:19302, stun:b.example,stun:[2001:db8::2]:3478' }).stun)
      .toEqual(['stun:a.example:19302', 'stun:b.example', 'stun:[2001:db8::2]:3478']);
    for (const bad of ['turn:a.example', 'a.example:3478', 'stun:', 'stun:a.example:99999', 'stun:a b', 'stun:a.example,', 'stun://a.example'])
      expect(() => loadConfig({ ...good, STUN_URLS: bad })).toThrow(/STUN_URLS/);
  });
  it('refuses short secrets, non-https origins and origins with paths', () => {
    expect(() => loadConfig({ ...good, HOOK_SECRET: 'short' })).toThrow(/HOOK_SECRET/);
    expect(() => loadConfig({ ...good, READ_PASS: undefined })).toThrow(/READ_PASS/);
    expect(() => loadConfig({ ...good, DATA_KEY: 'x' })).toThrow(/DATA_KEY/);
    expect(() => loadConfig({ ...good, PUBLIC_ORIGIN: 'http://cam.isec.net.cn' })).toThrow(/PUBLIC_ORIGIN/);
    expect(() => loadConfig({ ...good, PUBLIC_ORIGIN: 'https://cam.isec.net.cn/x' })).toThrow(/PUBLIC_ORIGIN/);
  });
});
