import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';

// Encrypts tokens saved in the database (the Spotify login), and signs the
// web server's one-time values. The key comes from APP_SECRET in .env, which
// scripts/deploy.sh makes once; a copy of the database alone can't be used.

const VERSION = 'v1';

/** A 32-byte key for one purpose, from APP_SECRET. */
export function deriveKey(appSecret: string, purpose: string): Buffer {
  if (appSecret.length < 32)
    throw new Error('APP_SECRET must be at least 32 characters.');
  return Buffer.from(hkdfSync('sha256', appSecret, 'ak-notifier', purpose, 32));
}

/** AES-256-GCM: "v1:" then base64 of IV, tag and ciphertext. */
export function encrypt(plain: string, key: Buffer): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return `${VERSION}:${Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64')}`;
}

/** Throws if the value was changed, or encrypted with another key. */
export function decrypt(sealed: string, key: Buffer): string {
  const [version, data] = sealed.split(':', 2);
  if (version !== VERSION || !data)
    throw new Error('Not a value this version can read.');
  const raw = Buffer.from(data, 'base64');
  const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
  decipher.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([
    decipher.update(raw.subarray(28)),
    decipher.final(),
  ]).toString('utf8');
}

export function sign(value: string, key: Buffer): string {
  return createHmac('sha256', key).update(value).digest('base64url');
}

export function verify(value: string, signature: string, key: Buffer): boolean {
  const expected = Buffer.from(sign(value, key));
  const given = Buffer.from(signature);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

/** A random value for APP_SECRET or a one-time OAuth state. */
export function randomSecret(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}
