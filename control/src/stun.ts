import { createSocket, type Socket } from 'node:dgram';
import { isIPv4 } from 'node:net';

const COOKIE = 0x2112a442;

function addressBytes(address: string): Buffer {
  if (isIPv4(address)) return Buffer.from(address.split('.').map(Number));
  const bare = address.split('%')[0]!
    .replace(/(\d+)\.(\d+)\.(\d+)\.(\d+)$/, (_, a, b, c, d) => `${(a * 256 + +b).toString(16)}:${(c * 256 + +d).toString(16)}`);
  const [head, tail] = bare.split('::').map(s => s ? s.split(':') : []);
  const groups = [...head!, ...Array(8 - head!.length - (tail?.length ?? 0)).fill('0'), ...tail ?? []];
  return Buffer.from(groups.map(g => g.padStart(4, '0')).join(''), 'hex');
}

/** RFC 8489 Binding only: the reply carries XOR-MAPPED-ADDRESS and nothing else, so it cannot amplify. */
export function stunReply(msg: Buffer, address: string, port: number): Buffer | null {
  if (msg.length < 20 || msg.length % 4 || msg.readUInt16BE(0) !== 0x0001 || msg.readUInt32BE(4) !== COOKIE || msg.readUInt16BE(2) !== msg.length - 20) return null;
  const ip = addressBytes(address);
  const out = Buffer.alloc(28 + ip.length);
  out.writeUInt16BE(0x0101, 0);
  out.writeUInt16BE(8 + ip.length, 2);
  msg.copy(out, 4, 4, 20);
  out.writeUInt16BE(0x0020, 20);
  out.writeUInt16BE(4 + ip.length, 22);
  out.writeUInt8(ip.length === 4 ? 1 : 2, 25);
  out.writeUInt16BE(port ^ (COOKIE >>> 16), 26);
  for (let i = 0; i < ip.length; i++) out[28 + i] = ip[i]! ^ out[4 + i]!;
  return out;
}

function listen(type: 'udp4' | 'udp6', port: number): Promise<Socket> {
  const socket = createSocket({ type, ipv6Only: type === 'udp6' });
  socket.on('message', (msg, from) => {
    const reply = stunReply(msg, from.address, from.port);
    // send() throws on a spoofed source port of 0; a failed send is the sender's problem.
    if (reply && from.port) socket.send(reply, from.port, from.address, () => {});
  });
  return new Promise((resolve, reject) => {
    socket.once('error', e => { socket.close(); reject(e); });
    socket.bind(port, () => { socket.removeAllListeners('error'); socket.on('error', () => {}); resolve(socket); });
  });
}

export async function startStun(port: number) {
  const v4 = await listen('udp4', port);
  const sockets = [v4];
  try { sockets.push(await listen('udp6', v4.address().port)); }
  catch (e) {
    if (!['EAFNOSUPPORT', 'EADDRNOTAVAIL'].includes((e as NodeJS.ErrnoException).code ?? '')) { v4.close(); throw e; }
  }
  return { port: v4.address().port, close: async () => { await Promise.all(sockets.map(s => new Promise<void>(r => s.close(() => r())))); } };
}
