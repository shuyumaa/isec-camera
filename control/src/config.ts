import type { Config } from './app.js';

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const need = (k: string, min = 32) => { const v = env[k]; if (!v || v.length < min) throw new Error(`${k} must be set (≥${min} chars)`); return v; };
  const origin = env.PUBLIC_ORIGIN ?? '';
  let u: URL | undefined; try { u = new URL(origin); } catch { /* handled below */ }
  if (!u || u.protocol !== 'https:' || u.origin !== origin) throw new Error('PUBLIC_ORIGIN must be an https origin like https://cam.isec.net.cn');
  const stun = env.STUN_URLS ? env.STUN_URLS.split(',').map(s => s.trim()) : [`stun:${u.hostname}:3478`];
  if (!stun.every(s => { const m = /^stun:(?:[A-Za-z0-9.-]+|\[[0-9A-Fa-f:.]+\])(?::(\d{1,5}))?$/.exec(s); return m && Number(m[1] ?? 3478) <= 65535; }))
    throw new Error('STUN_URLS must be a comma-separated list of stun:host[:port]');
  return {
    publicOrigin: origin, stun, hookSecret: need('HOOK_SECRET'), dataKey: need('DATA_KEY'), readUser: 'packager', readPass: need('READ_PASS'),
    keysDir: env.KEYS_DIR ?? '/data/keys', hlsDir: env.HLS_DIR ?? '/hls',
    mtxApi: env.MTX_API ?? 'http://mediamtx:9997', mtxRtsp: env.MTX_RTSP ?? 'rtsp://mediamtx:8554',
    secureCookies: true,
    // optional: enables the signed ISEC provisioning API
    ...(env.ISEC_SECRET ? { isecSecret: need('ISEC_SECRET') } : {}),
  };
}
