// A scene collection for OBS: all cameras, whoever the observer watches, each team in a row, and each camera on its own. No DOM: unit-tested in Node.
// Every scene shows the same browser source of a camera, and OBS neither stops nor reloads it, so switching scenes never reconnects,
// and a player sends their picture once however many scenes they are in.
const CANVAS = { x: 1920, y: 1080 }, GAP = 8;

/** `cameras`: [{ name, url }], `teams`: [{ name, cameras: their places in that list }], `watched`: the link that follows the observer. */
export function sceneCollection(cameras, teams = [], watched = '') {
  const taken = new Set(['All cameras', 'Observed player', 'Camera Observed player']);
  const unique = name => { let n = name, i = 2; while (taken.has(n)) n = `${name} (${i++})`; taken.add(n); return n; };
  const list = cameras.map(({ name, url }) => ({ url, source: unique(`Camera ${name}`), scene: unique(name) }));
  const across = Math.ceil(Math.sqrt(list.length)) || 1, down = Math.ceil(list.length / across) || 1;
  const width = Math.floor(Math.min((CANVAS.x - GAP * (across - 1)) / across, (CANVAS.y - GAP * (down - 1)) / down * 16 / 9)), height = Math.floor(width * 9 / 16);
  const left = Math.floor((CANVAS.x - across * (width + GAP) + GAP) / 2), top = Math.floor((CANVAS.y - down * (height + GAP) + GAP) / 2);
  const item = (name, i, pos, bounds) => ({ name, id: i + 1, visible: true, locked: false, pos, rot: 0, scale: { x: 1, y: 1 }, align: 5, bounds_type: 2, bounds_align: 0, bounds });
  const scene = (name, items) => ({ id: 'scene', name, settings: { id_counter: items.length, custom_size: false, items } });
  const browser = (name, url) => ({ id: 'browser_source', name, settings: { url, width: 1280, height: 720, css: '', shutdown: false, restart_when_active: false, reroute_audio: true } });
  // The row stands on the bottom edge.
  const w = Math.floor((CANVAS.x - GAP * 4) / 5), tall = Math.floor(w * 9 / 16);
  const rows = teams.map(t => scene(unique(t.name), t.cameras.map((c, i) => item(list[c].source, i, { x: Math.floor((CANVAS.x - t.cameras.length * (w + GAP) + GAP) / 2) + i * (w + GAP), y: CANVAS.y - tall }, { x: w, y: tall }))));
  // Bottom left, over the game. The PD moves it to where their HUD has room.
  const follow = watched ? [scene('Observed player', [item('Camera Observed player', 0, { x: 24, y: CANVAS.y - 270 - 24 }, { x: 480, y: 270 })])] : [];
  const names = ['All cameras', ...follow.map(s => s.name), ...rows.map(s => s.name), ...list.map(c => c.scene)];
  return {
    name: 'ISEC Camera', current_scene: names[0], current_program_scene: names[0], scene_order: names.map(name => ({ name })),
    sources: [
      // The voice goes through OBS, so that only the scene on air is heard.
      ...list.map(c => browser(c.source, c.url)), ...(watched ? [browser('Camera Observed player', watched)] : []),
      ...follow, ...rows,
      ...list.map(c => scene(c.scene, [item(c.source, 0, { x: 0, y: 0 }, CANVAS)])),
      scene(names[0], list.map((c, i) => item(c.source, i, { x: left + (i % across) * (width + GAP), y: top + Math.floor(i / across) * (height + GAP) }, { x: width, y: height }))),
    ],
  };
}
