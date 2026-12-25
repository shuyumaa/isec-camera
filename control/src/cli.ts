// Node calls its SQLite experimental, in the middle of the password prompt.
process.removeAllListeners('warning');
const { openDb } = await import('./db.js');
import { hashPassword, newTotpSecret } from './auth.js';
import { createInterface } from 'node:readline/promises';

// Usage: node dist/cli.js create-admin <username>   (password read from stdin, never argv)
const [cmd, username] = process.argv.slice(2);
if (cmd !== 'create-admin' || !username || !/^[a-zA-Z0-9_.-]{2,32}$/.test(username)) {
  console.error('usage: create-admin <username>'); process.exit(2);
}
// Turn terminal echo off while the password is typed (docker compose exec allocates a TTY).
const tty = process.stdin.isTTY;
if (tty) (await import('node:child_process')).spawnSync('stty', ['-echo'], { stdio: 'inherit' });
const rl = createInterface({ input: process.stdin, output: process.stderr, terminal: false });
process.stderr.write('Password (min 12 chars): ');
const pw = (await rl.question('')).trim(); rl.close();
if (tty) { (await import('node:child_process')).spawnSync('stty', ['echo'], { stdio: 'inherit' }); process.stderr.write('\n'); }
if (pw.length < 12) { console.error('password too short'); process.exit(2); }
const db = openDb(process.env.DB_PATH ?? '/data/isec-camera.db');
if (db.adminByUsername(username)) { console.error('admin exists'); process.exit(1); }
const secret = newTotpSecret();
db.createAdmin(username, await hashPassword(pw), secret);
console.log(`Admin "${username}" created.\nAdd to your authenticator app:\n  secret: ${secret}\n  otpauth://totp/ISEC%20Camera:${encodeURIComponent(username)}?secret=${secret}&issuer=ISEC%20Camera`);
