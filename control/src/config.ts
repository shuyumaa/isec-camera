import type { Config } from './app.js';

/** The relay, also on the port of websites for networks that let nothing else through: as UDP, and as TLS (deploy/front.conf). */
const turnUrls = (host: string) => [`turn:${host}:3478?transport=udp`, `turn:${host}:443?transport=udp`, `turns:${host}:443?transport=tcp`, `turn:${host}:3478?transport=tcp`];

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const need = (k: string, min = 32) => { const v = env[k]; if (!v || v.length < min) throw new Error(`${k} must be set (≥${min} chars)`); return v; };
  const origin = env.PUBLIC_ORIGIN ?? '';
  let u: URL | undefined; try { u = new URL(origin); } catch { /* handled below */ }
  if (!u || u.protocol !== 'https:' || u.origin !== origin) throw new Error('PUBLIC_ORIGIN must be an https origin like https://cam.isec.net.cn');
  // Both published UDP ports reach coturn. A network may only permit 443.
  const stun = env.STUN_URLS ? env.STUN_URLS.split(',').map(s => s.trim()) : [`stun:${u.hostname}:3478`, `stun:${u.hostname}:443`];
  if (!stun.every(s => { const m = /^stun:(?:[A-Za-z0-9.-]+|\[[0-9A-Fa-f:.]+\])(?::(\d{1,5}))?$/.exec(s); return m && Number(m[1] ?? 3478) <= 65535; }))
    throw new Error('STUN_URLS must be a comma-separated list of stun:host[:port]');
  const isecOrigin = env.ISEC_ORIGIN || 'https://isec.net.cn';
  let site: URL | undefined; try { site = new URL(isecOrigin); } catch { /* handled below */ }
  // Plain http only for a site on the same machine or Compose network, as in the end-to-end test.
  if (!site || site.origin !== isecOrigin || (site.protocol !== 'https:' && !/^(localhost|127\.0\.0\.1|isec-test)$/.test(site.hostname)))
    throw new Error('ISEC_ORIGIN must be an https origin like https://isec.net.cn');
  return {
    isecOrigin, opsDir: env.OPS_DIR || '/ops',
    publicOrigin: origin, stun, turn: turnUrls(u.hostname), dataKey: need('DATA_KEY'), secureCookies: true,
    // optional: enables the signed ISEC provisioning API
    ...(env.ISEC_SECRET ? { isecSecret: need('ISEC_SECRET') } : {}),
  };
}
