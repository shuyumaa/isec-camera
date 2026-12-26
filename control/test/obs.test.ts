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
  it('puts a team in one row along the bottom, out of the same sources', () => {
    const c = sceneCollection(cameras(10), [{ name: 'Lions', cameras: [0, 1, 2, 3, 4] }, { name: 'Lions', cameras: [5, 6, 7] }]);
    const [lions, others] = ['Lions', 'Lions (2)'].map(n => scenesOf(c).find((s: any) => s.name === n).settings.items);
    expect(lions.map((i: any) => i.name)).toEqual([0, 1, 2, 3, 4].map(n => `Camera P${n}`));
    expect(new Set(lions.map((i: any) => i.pos.y + i.bounds.y))).toEqual(new Set([1080]));
    expect(lions[0].pos.x).toBeLessThan(4); expect(lions[4].pos.x + lions[4].bounds.x).toBeLessThanOrEqual(1920);
    expect(others[0].pos.x).toBeGreaterThan(300);
    expect(sourcesOf(c)).toHaveLength(10);
  });
  it('has a scene that follows the observer, when there is a link for it', () => {
    const c = sceneCollection(cameras(3), [], 'https://cam.example.test/grid/#t/watched'), scene = scenesOf(c).find((s: any) => s.name === 'Observed player');
    expect(c.scene_order[1]).toEqual({ name: 'Observed player' });
    expect(sourcesOf(c).find((s: any) => s.name === scene.settings.items[0].name).settings).toMatchObject({ url: 'https://cam.example.test/grid/#t/watched', shutdown: false, restart_when_active: false });
    expect(scenesOf(sceneCollection(cameras(3))).some((s: any) => s.name === 'Observed player')).toBe(false);
  });
});
