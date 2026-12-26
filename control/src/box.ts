import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto';

/** AES-256-GCM for secrets at rest: links, PD tokens and photos. Format: iv[12] | tag[16] | ciphertext, as base64url for text. */
export function createBox(secret: string) {
  const key = createHash('sha256').update('isec-camera/box/v1\0' + secret).digest();
  function sealBytes(plain: Uint8Array): Buffer {
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', key, iv);
    const ct = Buffer.concat([c.update(plain), c.final()]);
    return Buffer.concat([iv, c.getAuthTag(), ct]);
  }
  function openBytes(b: Uint8Array): Buffer | null {
    try {
      if (b.length < 29) return null;
      const d = createDecipheriv('aes-256-gcm', key, b.subarray(0, 12));
      d.setAuthTag(b.subarray(12, 28));
      return Buffer.concat([d.update(b.subarray(28)), d.final()]);
    } catch { return null; }
  }
  return {
    sealBytes, openBytes,
    /** Tells whether two values are the same without keeping either. */
    mark: (value: string): string => createHmac('sha256', key).update('mark\0' + value).digest().subarray(0, 16).toString('base64url'),
    seal: (plain: string): string => sealBytes(Buffer.from(plain, 'utf8')).toString('base64url'),
    open: (sealed: string): string | null => openBytes(Buffer.from(sealed, 'base64url'))?.toString('utf8') ?? null,
  };
}
