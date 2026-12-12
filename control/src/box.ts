import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

/** AES-256-GCM for small secrets at rest (PD tokens). Format: base64url(iv[12] | tag[16] | ciphertext). */
export function createBox(secret: string) {
  const key = createHash('sha256').update('isec-camera/box/v1\0' + secret).digest();
  return {
    seal(plain: string): string {
      const iv = randomBytes(12);
      const c = createCipheriv('aes-256-gcm', key, iv);
      const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
      return Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64url');
    },
    open(sealed: string): string | null {
      try {
        const b = Buffer.from(sealed, 'base64url');
        if (b.length < 29) return null;
        const d = createDecipheriv('aes-256-gcm', key, b.subarray(0, 12));
        d.setAuthTag(b.subarray(12, 28));
        return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
      } catch { return null; }
    },
  };
}
