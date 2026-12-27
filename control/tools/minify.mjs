// Browsers get the pages' scripts and styles without comments and inner names. Run by `npm run build`, into dist/public.
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { transform } from 'esbuild';

export const small = async (name, code) => (await transform(code, { loader: name.endsWith('.css') ? 'css' : 'js', format: name.endsWith('.css') ? undefined : 'esm', minify: true, target: ['safari16.4', 'chrome110'], legalComments: 'none' })).code;

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const from = new URL('../public/', import.meta.url), to = new URL('../dist/public/', import.meta.url);
  rmSync(to, { recursive: true, force: true }); mkdirSync(to, { recursive: true });
  for (const f of readdirSync(from).filter(f => /\.(js|css)$/.test(f))) writeFileSync(new URL(f, to), await small(f, readFileSync(new URL(f, from), 'utf8')));
}
