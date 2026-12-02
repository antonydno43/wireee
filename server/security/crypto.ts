import crypto from 'node:crypto';

let ephemeralEncryptionKey: Buffer | null = null;
let ephemeralSessionSecret: string | null = null;

function getEncryptionKey(): Buffer {
  const envKey = process.env.CREDENTIAL_ENCRYPTION_KEY?.trim();
  if (envKey) {
    // Support 64-char hex or 32-byte base64 or arbitrary passphrase derived via SHA-256
    if (/^[0-9a-fA-F]{64}$/.test(envKey)) {
      return Buffer.from(envKey, 'hex');
    }
    const b64 = Buffer.from(envKey, 'base64');
    if (b64.length === 32) {
      return b64;
    }
    return crypto.createHash('sha256').update(envKey).digest();
  }
  if (!ephemeralEncryptionKey) {
    // Deterministic per-process fallback only when env var isn't set; warn in server startup
    ephemeralEncryptionKey = crypto.createHash('sha256').update('flowstudio-dev-vault-key').digest();
  }
  return ephemeralEncryptionKey;
}

export function isEncryptionKeyConfigured(): boolean {
  return Boolean(process.env.CREDENTIAL_ENCRYPTION_KEY?.trim());
}

export function getSessionSecret(): string {
  const envSecret = process.env.SESSION_SECRET?.trim();
  if (envSecret) return envSecret;
  if (!ephemeralSessionSecret) {
    ephemeralSessionSecret = crypto.randomBytes(32).toString('hex');
  }
  return ephemeralSessionSecret;
}

export function encryptCredentialPayload(payload: Record<string, unknown>): string {
  const key = getEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const plaintext = Buffer.from(JSON.stringify(payload), 'utf8');
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return JSON.stringify({
    v: 1,
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    data: encrypted.toString('base64'),
  });
}

export function decryptCredentialPayload(encryptedBlob: string): Record<string, unknown> {
  const parsed = JSON.parse(encryptedBlob) as {
    v: number;
    iv: string;
    tag: string;
    data: string;
  };
  const key = getEncryptionKey();
  const iv = Buffer.from(parsed.iv, 'base64');
  const tag = Buffer.from(parsed.tag, 'base64');
  const data = Buffer.from(parsed.data, 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  const decrypted = Buffer.concat([decipher.update(data), decipher.final()]);
  return JSON.parse(decrypted.toString('utf8')) as Record<string, unknown>;
}

export function maskSecret(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length <= 4) return '••••';
  return `${trimmed.slice(0, 3)}••••${trimmed.slice(-4)}`;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const [salt, keyHex] = storedHash.split(':');
  if (!salt || !keyHex) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const storedBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== storedBuf.length) return false;
  return crypto.timingSafeEqual(derived, storedBuf);
}

export function hashApiKey(rawKey: string): string {
  return crypto.createHash('sha256').update(rawKey).digest('hex');
}

export function generateRandomToken(bytes = 24): string {
  return crypto.randomBytes(bytes).toString('base64url');
}

export function verifyHmacSha256(
  payload: string,
  secret: string,
  providedHex: string
): boolean {
  const expected = crypto.createHmac('sha256', secret).update(payload).digest('hex');
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(providedHex.replace(/^sha256=/, ''), 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function redactSecrets<T>(obj: T): T {
  const SENSITIVE_KEYS = new Set([
    'password',
    'secret',
    'token',
    'apiKey',
    'api_key',
    'accessToken',
    'refreshToken',
    'authorization',
    'encrypted_credentials',
    'encrypted_signing_secret',
  ]);

  if (Array.isArray(obj)) {
    return obj.map((item) => redactSecrets(item)) as unknown as T;
  }
  if (obj && typeof obj === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      if (SENSITIVE_KEYS.has(k) || k.toLowerCase().includes('secret')) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redactSecrets(v);
      }
    }
    return out as T;
  }
  return obj;
}
