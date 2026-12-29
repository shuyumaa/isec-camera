import { expect, it } from 'vitest';
// @ts-expect-error plain JS
import { reportLine } from '../public/board-core.js';

const MIN = 60_000, fine = { live: 95 * MIN, offs: 0, off: 0, early: 0, repairs: 0, fps: 29, kbps: 2350, width: 1280, height: 720, relay: 0, trouble: [], again: 0 };
it('puts a camera’s match into words', () => {
  expect(reportLine({ ...fine, relay: null }).path).toBe('Unknown');
  expect(reportLine(fine)).toEqual({ found: [], again: '', live: '1 h 35 min', off: '–', picture: '1280 × 720, 29 fps', speed: '2.4 Mbps', path: 'Direct' });
  expect(reportLine({ ...fine, live: 20_000, offs: 1, off: 45_000, fps: 12, kbps: 640, relay: 1, trouble: ['off', 'slow', 'upload'], again: 1 }))
    .toEqual({ found: ['Slow upload'], again: 'Also in an earlier match', live: '20 s', off: 'Once, 45 s', picture: '1280 × 720, 12 fps', speed: '640 kbps', path: 'Through the server' });
  expect(reportLine({ ...fine, offs: 3, off: 4 * MIN, early: 26 * MIN, repairs: 5, relay: .4, trouble: ['off', 'gone', 'breaks', 'network', 'device', 'camera'], again: 2 }))
    .toMatchObject({ found: ['Disconnected 26 min before the others', 'Connection broke 5 times', 'Unstable network', 'Slow device', 'Slow camera'], again: 'Also in 2 earlier matches', off: '3 times, 4 min', path: 'Both' });
  expect(reportLine({ ...fine, fps: 11, trouble: ['slow'] }).found).toEqual(['Low frame rate']);
  expect(reportLine({ ...fine, offs: 1, off: 30_000, trouble: ['off'] }).found).toEqual(['Disconnected']);
  expect(reportLine({ ...fine, fps: null, kbps: null, relay: null, width: 0, height: 0 })).toMatchObject({ picture: '–', speed: '–', path: 'Not watched' });
});
