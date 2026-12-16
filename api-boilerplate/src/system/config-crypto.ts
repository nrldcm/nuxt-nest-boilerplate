import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import { deriveKey } from '../common/crypto/secrets.js';

const VERSION = 'v1';
const IV_BYTES = 12;
const TAG_BYTES = 16;
const FINGERPRINT_LENGTH = 8;
const MIN_LENGTH_FOR_SUFFIX = 16;

export interface SecretHint {
  fingerprint: string;
  last4: string | null;
}

/**
 * Seals configuration at rest with AES-256-GCM. The key comes from CONFIG_MASTER_KEY through HKDF, and
 * the additional data binds a ciphertext to its row so it cannot be moved to another key.
 */
export class ConfigCrypto {
  private readonly key: Buffer;
  private readonly fingerprintKey: Buffer;

  constructor(masterKey: string) {
    this.key = deriveKey(masterKey, 'config-values');
    this.fingerprintKey = deriveKey(masterKey, 'config-fingerprint');
  }

  seal(plaintext: string, aad: string): string {
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    cipher.setAAD(Buffer.from(aad));
    const body = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    return `${VERSION}.${Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url')}`;
  }

  open(sealed: string, aad: string): string {
    const [version, payload] = sealed.split('.');
    if (version !== VERSION || !payload) throw new Error('Unsupported sealed value');
    const raw = Buffer.from(payload, 'base64url');
    if (raw.length < IV_BYTES + TAG_BYTES) throw new Error('Corrupt sealed value');
    const decipher = createDecipheriv('aes-256-gcm', this.key, raw.subarray(0, IV_BYTES));
    decipher.setAAD(Buffer.from(aad));
    decipher.setAuthTag(raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
    return Buffer.concat([decipher.update(raw.subarray(IV_BYTES + TAG_BYTES)), decipher.final()]).toString('utf8');
  }

  fingerprint(value: string): string {
    return createHmac('sha256', this.fingerprintKey).update(value).digest('hex').slice(0, FINGERPRINT_LENGTH);
  }

  /** The suffix is shown only for values long enough that four characters reveal little. */
  hint(value: string): SecretHint {
    return { fingerprint: this.fingerprint(value), last4: value.length >= MIN_LENGTH_FOR_SUFFIX ? value.slice(-4) : null };
  }
}
