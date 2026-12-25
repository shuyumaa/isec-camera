import { describe, it, expect } from 'vitest';
import { createSocket } from 'node:dgram';
import { randomBytes } from 'node:crypto';
import { stunReply, startStun } from '../src/stun.js';

const COOKIE = '2112a442';
const request = (type = '0001', body = '', length = body.length / 2, cookie = COOKIE) =>
  Buffer.from(type + length.toString(16).padStart(4, '0') + cookie + randomBytes(12).toString('hex') + body, 'hex');

/** Decodes the single XOR-MAPPED-ADDRESS of a Binding success response. */
function decode(req: Buffer, res: Buffer) {
  expect(res.readUInt16BE(0)).toBe(0x0101);
  expect(res.readUInt16BE(2)).toBe(res.length - 20);
  expect(res.subarray(4, 20)).toEqual(req.subarray(4, 20));
  expect(res.readUInt16BE(20)).toBe(0x0020);
  const len = res.readUInt16BE(22);
  expect(res.length).toBe(24 + len);
  const port = res.readUInt16BE(26) ^ 0x2112;
  const addr = Buffer.from(res.subarray(28).map((b, i) => b ^ req[4 + i]!));
  const address = res[25] === 1 ? [...addr].join('.') : addr.toString('hex').match(/.{4}/g)!.join(':');
  return { family: res[25], address, port };
}

describe('STUN responder', () => {
  it('reflects an IPv4 source address', () => {
    const req = request();
    expect(decode(req, stunReply(req, '203.0.113.7', 54321)!)).toEqual({ family: 1, address: '203.0.113.7', port: 54321 });
  });
  it('reflects an IPv6 source address', () => {
    const req = request();
    expect(decode(req, stunReply(req, '2001:db8::7', 1024)!)).toEqual({ family: 2, address: '2001:0db8:0000:0000:0000:0000:0000:0007', port: 1024 });
  });
  it('handles zone ids and embedded IPv4', () => {
    const req = request();
    expect(decode(req, stunReply(req, 'fe80::1%eth0', 1)!).address).toBe('fe80:0000:0000:0000:0000:0000:0000:0001');
    expect(decode(req, stunReply(req, '64:ff9b::192.0.2.1', 1)!).address).toBe('0064:ff9b:0000:0000:0000:0000:c000:0201');
  });
  it('ignores anything but a well-formed Binding request', () => {
    for (const bad of [
      request().subarray(0, 19),
      request('0001', '', 0, '2112a443'),
      request('0101'),
      request('0003'),
      request('0001', '', 4),
      request('0001', '80220000', 0),
      request('0001', '0000', 2),
    ]) expect(stunReply(bad, '203.0.113.7', 5000)).toBeNull();
  });
  it('cannot amplify', () => {
    const req = request();
    for (const address of ['203.0.113.7', '2001:db8::7']) expect(stunReply(req, address, 5)!.length - req.length).toBeLessThanOrEqual(24);
  });
  it('answers over a real UDP socket', async () => {
    const server = await startStun(0);
    const client = createSocket('udp4');
    try {
      const req = request();
      const res = await new Promise<Buffer>((resolve, reject) => {
        client.once('message', resolve);
        client.send(Buffer.from('junk'), server.port, '127.0.0.1');
        client.send(req, server.port, '127.0.0.1', e => { if (e) reject(e); });
      });
      expect(decode(req, res)).toEqual({ family: 1, address: '127.0.0.1', port: client.address().port });
    } finally { client.close(); await server.close(); }
  });
});
