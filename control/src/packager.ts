import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Config } from './app.js';
import type { Keyring } from './keys.js';
import { isStreamId } from './tokens.js';

const ROTATE_MS = 10 * 60_000;
interface Job { proc?: ChildProcess; codec: string; stopping: boolean; restarts: number; rotate: NodeJS.Timeout; restartTimer?: NodeJS.Timeout }
export type Packager = ReturnType<typeof createPackager>;

/** One ffmpeg per live stream: RTSP (internal) → AES-128 HLS on tmpfs. H.264 is remuxed (-c copy), never re-encoded. */
export function createPackager(o: { cfg: Config; keyring: Keyring; ffmpeg?: string; onEvent?: (stream: string, msg: string) => void }) {
  const jobs = new Map<string, Job>();
  const hlsRoot = resolve(o.cfg.hlsDir);
  const log = o.onEvent ?? (() => {});

  function args(stream: string, codec: string): string[] {
    if (!isStreamId(stream)) throw new Error('bad stream');
    const u = new URL(o.cfg.mtxRtsp);
    const src = `${u.protocol}//${encodeURIComponent(o.cfg.readUser)}:${encodeURIComponent(o.cfg.readPass)}@${u.host}/live/${stream}`;
    const dir = join(hlsRoot, stream);
    const video = codec === 'H264' ? ['-c:v', 'copy']
      : ['-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'zerolatency', '-g', '60', '-sc_threshold', '0', '-b:v', '12M'];
    return ['-hide_banner', '-loglevel', 'error', '-nostdin', '-rtsp_transport', 'tcp', '-timeout', '5000000', '-i', src,
      '-map', '0:v:0', ...video, '-an',
      '-f', 'hls', '-hls_time', '2', '-hls_list_size', '6', '-hls_allow_cache', '0',
      '-hls_flags', 'delete_segments+periodic_rekey+independent_segments+temp_file',
      '-hls_key_info_file', o.keyring.keyInfoPath(stream),
      '-hls_segment_filename', join(dir, 'seg_%d.ts'), join(dir, 'index.m3u8')];
  }

  function launch(stream: string, job: Job) {
    const p = spawn(o.ffmpeg ?? 'ffmpeg', args(stream, job.codec), { stdio: ['ignore', 'ignore', 'pipe'] });
    job.proc = p;
    let err = '';
    p.stderr?.on('data', d => { err = (err + d).slice(-500); });
    p.on('exit', code => {
      if (job.stopping || jobs.get(stream) !== job) return;
      job.restarts++;
      log(stream, `packager exited (${code}) ${err.trim().split('\n').pop() ?? ''}`);
      job.restartTimer = setTimeout(() => { if (!job.stopping) launch(stream, job); }, Math.min(500 * 2 ** Math.min(job.restarts, 5), 10_000));
    });
  }

  return {
    args,
    running: (s: string) => jobs.has(s),
    start(stream: string, codec: string) {
      if (jobs.has(stream) || !isStreamId(stream)) return;
      mkdirSync(join(hlsRoot, stream), { recursive: true, mode: 0o755 });
      o.keyring.rotate(stream);
      const job: Job = { codec, stopping: false, restarts: 0, rotate: setInterval(() => o.keyring.rotate(stream), ROTATE_MS) };
      jobs.set(stream, job);
      launch(stream, job);
    },
    async stop(stream: string) {
      const job = jobs.get(stream); if (!job) return;
      job.stopping = true; clearInterval(job.rotate); clearTimeout(job.restartTimer); jobs.delete(stream);
      const p = job.proc;
      if (p && p.exitCode === null && p.signalCode === null) {
        await new Promise<void>(res => { const t = setTimeout(() => { p.kill('SIGKILL'); res(); }, 3000); p.once('exit', () => { clearTimeout(t); res(); }); p.kill('SIGTERM'); });
      }
      rmSync(join(hlsRoot, stream), { recursive: true, force: true });
      o.keyring.remove(stream);
    },
    /** Make the running set match what MediaMTX reports as live. */
    async reconcile(live: { stream: string; codec: string }[]) {
      const want = new Map(live.map(l => [l.stream, l.codec]));
      for (const s of [...jobs.keys()]) if (!want.has(s)) await this.stop(s);
      for (const [s, c] of want) this.start(s, c);
    },
    async stopAll() { for (const s of [...jobs.keys()]) await this.stop(s); },
  };
}
