import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, rmSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Config } from './app.js';
import type { Keyring } from './keys.js';
import { isStreamId } from './tokens.js';

const ROTATE_MS = 10 * 60_000;
interface Job { proc?: ChildProcess; stopping: boolean; restarts: number; rotate: NodeJS.Timeout; restartTimer?: NodeJS.Timeout }
export type Packager = ReturnType<typeof createPackager>;

/** One ffmpeg per live stream: RTSP (internal) → AES-128 HLS on tmpfs. H.264 is copied (-c copy). Nothing is ever
 * transcoded: a camera sending another codec gets no HLS and is shown by the live view only. */
export function createPackager(o: { cfg: Config; keyring: Keyring; ffmpeg?: string; onEvent?: (stream: string, msg: string) => void }) {
  const jobs = new Map<string, Job>();
  const stopping = new Map<string, Promise<void>>();
  const hlsRoot = resolve(o.cfg.hlsDir);
  const log = o.onEvent ?? (() => {});

  function args(stream: string): string[] {
    if (!isStreamId(stream)) throw new Error('bad stream');
    const u = new URL(o.cfg.mtxRtsp);
    const src = `${u.protocol}//${encodeURIComponent(o.cfg.readUser)}:${encodeURIComponent(o.cfg.readPass)}@${u.host}/live/${stream}`;
    const dir = join(hlsRoot, stream);
    return ['-hide_banner', '-loglevel', 'error', '-nostdin', '-rtsp_transport', 'tcp', '-timeout', '5000000', '-i', src,
      '-map', '0:v:0', '-c:v', 'copy', '-an',
      '-f', 'hls', '-hls_time', '2', '-hls_list_size', '6', '-hls_allow_cache', '0',
      // epoch numbering + discontinuity: a restarted packager continues the sequence, so OBS/vMix keep playing
      '-hls_start_number_source', 'epoch',
      '-hls_flags', 'delete_segments+periodic_rekey+independent_segments+temp_file+discont_start',
      '-hls_key_info_file', o.keyring.keyInfoPath(stream),
      '-hls_segment_filename', join(dir, 'seg_%d.ts'), join(dir, 'index.m3u8')];
  }

  function launch(stream: string, job: Job) {
    const p = spawn(o.ffmpeg ?? 'ffmpeg', args(stream), { stdio: ['ignore', 'ignore', 'pipe'] });
    job.proc = p;
    // ffmpeg diagnostics can contain the authenticated RTSP URL. Never forward them.
    p.stderr?.resume();
    p.on('error', () => log(stream, 'Could not run ffmpeg'));
    const began = Date.now();
    p.on('close', code => {
      if (job.stopping || jobs.get(stream) !== job) return;
      delete job.proc;
      job.restarts = Date.now() - began > 60_000 ? 1 : job.restarts + 1;   // a stable run resets the backoff
      log(stream, `packager exited (${code})`);
      job.restartTimer = setTimeout(() => { if (!job.stopping) launch(stream, job); }, Math.min(500 * 2 ** Math.min(job.restarts, 5), 10_000));
    });
  }

  return {
    args,
    running: (s: string) => !!jobs.get(s)?.proc,
    playlistFresh(stream: string, since: number, now: number): boolean {
      if (!isStreamId(stream)) return false;
      try {
        const file = statSync(join(hlsRoot, stream, 'index.m3u8'), { throwIfNoEntry: false });
        return !!file?.size && file.mtimeMs >= since && now - file.mtimeMs < 15_000;
      } catch { return false; }
    },
    /** Bytes currently on disk for a stream's HLS output (a publisher that never sends keyframes grows one segment forever). */
    dirBytes(s: string): number {
      if (!isStreamId(s)) return 0;
      try { return readdirSync(join(hlsRoot, s)).reduce((n, f) => { try { return n + statSync(join(hlsRoot, s, f)).size; } catch { return n; } }, 0); }
      catch { return 0; }
    },
    start(stream: string) {
      if (jobs.has(stream) || stopping.has(stream) || !isStreamId(stream)) return;
      mkdirSync(join(hlsRoot, stream), { recursive: true, mode: 0o755 });
      o.keyring.rotate(stream);
      const job: Job = { stopping: false, restarts: 0, rotate: setInterval(() => { try { o.keyring.rotate(stream); } catch (e) { log(stream, `key rotation failed: ${(e as Error).message}`); } }, ROTATE_MS) };
      jobs.set(stream, job);
      launch(stream, job);
    },
    // Polls, substitutions and link rotations can overlap. Wait for the same cleanup
    // before allowing a new packager to reuse this seat's directory and keyring.
    stop(stream: string): Promise<void> {
      const pending = stopping.get(stream);
      if (pending) return pending;
      const job = jobs.get(stream);
      if (!job) return Promise.resolve();
      job.stopping = true;
      clearInterval(job.rotate);
      clearTimeout(job.restartTimer);
      jobs.delete(stream);
      const cleanup = async () => {
        const p = job.proc;
        if (p && p.exitCode === null && p.signalCode === null) {
          await new Promise<void>(resolve => {
            const timer = setTimeout(() => p.kill('SIGKILL'), 3000);
            p.once('close', () => { clearTimeout(timer); resolve(); });
            p.kill('SIGTERM');
          });
        }
        rmSync(join(hlsRoot, stream), { recursive: true, force: true });
        o.keyring.remove(stream);
      };
      const done = cleanup().finally(() => stopping.delete(stream));
      stopping.set(stream, done);
      return done;
    },
    /** Make the running set match the H.264 cameras MediaMTX reports as live. */
    async reconcile(live: { stream: string; codec: string }[]) {
      const want = new Set(live.filter(l => l.codec === 'H264').map(l => l.stream));
      await Promise.all([...jobs.keys()].filter(s => !want.has(s)).map(s => this.stop(s)));
      for (const s of want) this.start(s);
    },
    async stopAll() { await Promise.all([...stopping.values(), ...[...jobs.keys()].map(s => this.stop(s))]); },
  };
}
