import crypto from 'node:crypto';

/**
 * F18 — RFC 6238 TOTP (SHA-1, 6 digits, 30-second step).
 *
 * Secrets are base32 (server-generated from 20 random bytes). Verification
 * accepts the previous/current/next time step (windowSteps = 1 by default).
 */

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** Generate a 20-random-byte base32 secret (32 chars, no padding). */
export function generateTotpSecretBase32(): string {
  const bytes = crypto.randomBytes(20);
  return base32Encode(bytes);
}

/**
 * Build the otpauth:// URL for QR rendering (frontend renders the QR code
 * client-side with the `qrcode` npm package from this string).
 */
export function buildOtpauthUrl(secret: string, email: string): string {
  const issuer = encodeURIComponent('Flow Studio');
  const account = encodeURIComponent(email);
  return `otpauth://totp/Flow%20Studio:${account}?secret=${secret}&issuer=${issuer}&algorithm=SHA1&digits=6&period=30`;
}

/** Verify a 6-digit TOTP code against a base32 secret. */
export function verifyTotpCode(secretBase32: string, code: string, windowSteps = 1): boolean {
  const normalized = (code || '').replace(/\s+/g, '');
  if (!/^\d{6}$/.test(normalized)) return false;

  const key = base32Decode(secretBase32);
  if (key.length === 0) return false;

  const counter = Math.floor(Date.now() / 1000 / 30);
  for (let offset = -windowSteps; offset <= windowSteps; offset++) {
    const step = counter + offset;
    if (step < 0) continue;
    const expected = hotp(key, step);
    const a = Buffer.from(expected, 'utf8');
    const b = Buffer.from(normalized, 'utf8');
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
      return true;
    }
  }
  return false;
}

// ---------------------------------------------------------------------------
// Internals
// ---------------------------------------------------------------------------

function base32Encode(buffer: Buffer): string {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

function base32Decode(input: string): Buffer {
  const clean = input.toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const char of clean) {
    const idx = BASE32_ALPHABET.indexOf(char);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

/** RFC 4226 HOTP (used by RFC 6238 TOTP with a time-derived counter). */
function hotp(key: Buffer, counter: number): string {
  const counterBuf = Buffer.alloc(8);
  // Write the counter as a big-endian 64-bit integer.
  counterBuf.writeUInt32BE(Math.floor(counter / 0x100000000), 0);
  counterBuf.writeUInt32BE(counter % 0x100000000, 4);

  const digest = crypto.createHmac('sha1', key).update(counterBuf).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const binary =
    ((digest[offset] & 0x7f) << 24) |
    ((digest[offset + 1] & 0xff) << 16) |
    ((digest[offset + 2] & 0xff) << 8) |
    (digest[offset + 3] & 0xff);
  return String(binary % 1_000_000).padStart(6, '0');
}
