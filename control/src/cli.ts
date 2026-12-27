// Node calls its SQLite experimental, in the middle of the password prompt.
process.removeAllListeners('warning');
const { openDb } = await import('./db.js');
const { consentTable, takeCopy, writeCopy } = await import('./backup.js');
import { hashPassword, newTotpSecret } from './auth.js';
import { createBox } from './box.js';
import { sealTotp } from './totp.js';
import { createInterface } from 'node:readline/promises';

// Usage: node dist/cli.js create-admin <username>   (password read from stdin, never argv)
//        node dist/cli.js reset-admin <username>    (a new password and authenticator, when nobody else can make a link)
//        node dist/cli.js consents                  (who agreed to the player check, as CSV)
//        node dist/cli.js backup | restore          (the database to stdout, or from stdin: for deploy/backup.sh)
const [cmd, username] = process.argv.slice(2), path = process.env.DB_PATH ?? '/data/isec-camera.db';
const fail = (e: unknown): never => { console.error((e as Error).message); process.exit(1); };
if (cmd === 'backup') await writeCopy(path, process.stdout).catch(fail);
else if (cmd === 'restore') await takeCopy(path, process.stdin).catch(fail);
else if (cmd === 'consents') process.stdout.write(consentTable(openDb(path).consents()));
else if ((cmd === 'create-admin' || cmd === 'reset-admin') && username && /^[a-zA-Z0-9_.-]{2,32}$/.test(username)) await admin(username, cmd === 'reset-admin');
else { console.error('usage: create-admin <username> | reset-admin <username> | consents | backup | restore'); process.exit(2); }

async function admin(username: string, again: boolean) {
  const key = process.env.DATA_KEY ?? '';
  if (key.length < 32) { console.error('DATA_KEY must be set (≥32 chars)'); process.exit(2); }
  // Turn terminal echo off while the password is typed (docker compose exec allocates a TTY).
  const tty = process.stdin.isTTY;
  if (tty) (await import('node:child_process')).spawnSync('stty', ['-echo'], { stdio: 'inherit' });
  const rl = createInterface({ input: process.stdin, output: process.stderr, terminal: false });
  process.stderr.write('Password (min 12 chars): ');
  const pw = (await rl.question('')).trim(); rl.close();
  if (tty) { (await import('node:child_process')).spawnSync('stty', ['echo'], { stdio: 'inherit' }); process.stderr.write('\n'); }
  if (pw.length < 12) { console.error('password too short'); process.exit(2); }
  const db = openDb(path), known = db.adminByUsername(username);
  if (!!known !== again) { console.error(again ? 'no such admin' : 'admin exists: use reset-admin'); process.exit(1); }
  const secret = newTotpSecret(), sealed = sealTotp(createBox(key), secret), hash = await hashPassword(pw);
  if (known) db.setSignIn(known.id, hash, sealed, 0); else db.createAdmin(username, hash, sealed);
  console.log(`Admin "${username}" ${again ? 'reset. The old password and authenticator no longer work' : 'created'}.\nAdd to your authenticator app:\n  secret: ${secret}\n  otpauth://totp/ISEC%20Camera:${encodeURIComponent(username)}?secret=${secret}&issuer=ISEC%20Camera`);
}
