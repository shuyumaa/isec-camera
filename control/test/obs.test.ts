import { describe, expect, it } from 'vitest';
import { sceneCollection } from '../public/obs-core.js';

const cameras = (n: number) => Array.from({ length: n }, (_, i) => ({ name: `P${i}`, url: `https://x/grid/#t/${i}` }));
const sourcesOf = (c: any) => c.sources.filter((s: any) => s.id === 'browser_source');
const scenesOf = (c: any) => c.sources.filter((s: any) => s.id === 'scene');

describe('the scenes for OBS', () => {
  it('never lets OBS stop or reload a camera, and hands it the sound', () => {
    const all = sourcesOf(sceneCollection(cameras(10)));
    expect(all).toHaveLength(10);
    for (const s of all) expect(s.settings).toMatchObject({ shutdown: false, restart_when_active: false, reroute_audio: true });
  });
  it('has one source per camera, shared by its own scene and the one with all of them', () => {
    const c = sceneCollection(cameras(10)), [own, ...rest] = scenesOf(c), all = rest.at(-1);
    expect(own.settings.items.map((i: any) => i.name)).toEqual(['Camera P0']);
    expect(all.name).toBe('All cameras');
    expect(all.settings.items.map((i: any) => i.name)).toEqual(sourcesOf(c).map((s: any) => s.name));
    expect(new Set(sourcesOf(c).map((s: any) => s.settings.url)).size).toBe(10);
  });
  it('keeps every camera inside the picture, and none on top of another', () => {
    for (const n of [1, 2, 3, 5, 10, 36]) {
      const items = scenesOf(sceneCollection(cameras(n))).at(-1).settings.items;
      for (const { pos, bounds } of items) { expect(pos.x + bounds.x).toBeLessThanOrEqual(1920); expect(Math.min(pos.x, pos.y)).toBeGreaterThanOrEqual(0); expect(pos.y + bounds.y).toBeLessThanOrEqual(1080); }
      expect(new Set(items.map((i: any) => `${i.pos.x},${i.pos.y}`)).size).toBe(n);
    }
  });
  it('gives players of the same name names of their own', () => {
    const c = sceneCollection([{ name: 'All cameras', url: 'a' }, { name: 'Bo', url: 'b' }, { name: 'Bo', url: 'c' }, { name: 'Camera Bo', url: 'd' }]);
    const names = c.sources.map((s: any) => s.name);
    expect(new Set(names).size).toBe(names.length);
    expect(c.scene_order.map((s: any) => s.name).sort()).toEqual(scenesOf(c).map((s: any) => s.name).sort());
  });
});
