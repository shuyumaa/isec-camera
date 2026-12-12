const ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' };
export class Safe { constructor(readonly v: string) {} toString() { return this.v; } }
export const raw = (s: string) => new Safe(s);
export const esc = (s: unknown) => String(s ?? '').replace(/[&<>"'`]/g, c => ESC[c]!);
const render = (v: unknown): string => v instanceof Safe ? v.v : Array.isArray(v) ? v.map(render).join('') : esc(v);
/** Auto-escaping tagged template. */
export function html(strings: TemplateStringsArray, ...vals: unknown[]): Safe {
  let out = strings[0]!;
  vals.forEach((v, i) => { out += render(v) + strings[i + 1]!; });
  return new Safe(out);
}
