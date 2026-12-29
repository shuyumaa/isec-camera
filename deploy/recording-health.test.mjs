import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkRecording } from './recording-health.mjs';

const start = Date.UTC(2026, 0, 1), minute = 60_000;
async function fixture(t) {
  const folder = await mkdtemp(join(tmpdir(), 'private-recording-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const add = async (name, minutes, body = 'media') => {
    const path = join(folder, name), date = new Date(start + minutes * minute);
    await writeFile(path, body);
    await utimes(path, date, date);
  };
  const check = (minutes, minGiB = 0) => checkRecording({ folder, station: 'M1', perSide: 1, minGiB, start }, start + minutes * minute);
  return { folder, add, check };
}

test('checks available disk during startup grace and alerts if neither first file arrives', async t => {
  const { check } = await fixture(t);
  assert.deepEqual(await check(5, 1e9), { lowDisk: true, waiting: true, missing: 0 });
  assert.deepEqual(await check(6.1), { lowDisk: false, waiting: false, missing: 2 });
});

test('checks every seat separately and recovers on a completed rotation', async t => {
  const { check, add } = await fixture(t);
  await add('M1-A1 Private Name 12-05-00.mp4', 5);
  await add('M1-B1 Another 12-05-00 (2).webm', 5);
  assert.equal((await check(10)).missing, 0);
  await add('M1-A1 Private Name 12-10-00.mp4', 10);
  await add('M1-A1 Private Name 12-10-01.mp4', 10);
  await add('M1-B1 Another 12-10-00.webm', 10, '');
  const report = await check(11.1);
  assert.equal(report.missing, 1);
  assert.doesNotMatch(JSON.stringify(report), /Private|Another|M1-|private-recording/);
  await add('M1-B1 Another 12-10-00.webm', 11.2);
  assert.equal((await check(11.3)).missing, 0);
});

test('ignores other stations, future timestamps, symlinks, timelines and temporary files', async t => {
  const { folder, add, check } = await fixture(t);
  await add('M2-B1 Sample 12-05-00.mp4', 5);
  await add('M1-A1 Sample 12-05-00.mp4.crswap', 5);
  await add('M1-A1 Sample 12-05-00.mp4', 10);
  await add('Timeline 12-05-00.xml', 5);
  await symlink(join(folder, 'Timeline 12-05-00.xml'), join(folder, 'M1-B1 Sample 12-05-00.mp4'));
  assert.equal((await check(6.1)).missing, 2);
});

test('requires operator opt-in and redacts failures', () => {
  for (const args of [['PrivateFolder', 'M1'], ['--active', 'PrivateFolder', 'M1'], ['--active', 'PrivateFolder', 'M1', '0']]) {
    const r = spawnSync(process.execPath, [join(import.meta.dirname, 'recording-health.mjs'), ...args], { encoding: 'utf8', timeout: 3000 });
    assert.equal(r.status, 2);
    assert.doesNotMatch(r.stderr + r.stdout, /PrivateFolder|Error:|\bat file:/);
  }
});
