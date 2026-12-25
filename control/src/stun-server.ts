import { startStun } from './stun.js';

const stun = await startStun(Number(process.env.STUN_PORT ?? 3478));
console.log(`stun listening on udp/${stun.port}`);
for (const sig of ['SIGTERM', 'SIGINT'] as const) process.once(sig, async () => { await stun.close(); process.exit(0); });
