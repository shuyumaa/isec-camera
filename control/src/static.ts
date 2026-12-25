import { readdirSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';

const TYPES: Record<string, string> = { txt: 'text/plain; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', svg: 'image/svg+xml', woff2: 'font/woff2', ico: 'image/x-icon', png: 'image/png', webp: 'image/webp' };

/** Serves files from ./public loaded into memory at boot. Requests never touch the filesystem. */
export function registerStatic(app: FastifyInstance) {
  const dir = fileURLToPath(new URL('../public/', import.meta.url));
  const files = new Map<string, { body: Buffer; type: string; etag: string }>();
  for (const f of readdirSync(dir)) {
    const ext = f.split('.').pop()!;
    if (!/^[a-z0-9-]+\.[a-z0-9]+$/.test(f) || !TYPES[ext]) continue;
    const body = readFileSync(dir + f);
    files.set(f, { body, type: TYPES[ext]!, etag: '"' + createHash('sha256').update(body).digest('base64url').slice(0, 16) + '"' });
  }
  app.get<{ Params: { f: string } }>('/static/:f', async (req, reply) => {
    const file = files.get(req.params.f);
    // Tally's pictures are for these pages. Opened by address or shown on another site, they aren't there. (Old browsers don't say.)
    const { 'sec-fetch-dest': dest = 'image', 'sec-fetch-site': site = 'same-origin' } = req.headers;
    const taken = req.params.f.startsWith('tally-') && req.params.f.endsWith('.webp') && (dest !== 'image' || site !== 'same-origin');
    if (req.params.f.startsWith('tally-')) reply.header('Vary', 'Sec-Fetch-Dest, Sec-Fetch-Site');
    if (!file || taken) return reply.code(404).type('text/plain').send('Not found');
    reply.header('Cache-Control', file.type.startsWith('font/') ? 'public, max-age=300, must-revalidate' : 'public, no-cache').header('ETag', file.etag);
    if (req.headers['if-none-match'] === file.etag) return reply.code(304).send();
    return reply.type(file.type).send(file.body);
  });
}
