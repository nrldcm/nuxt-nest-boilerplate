import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { deriveKey } from '../../common/crypto/secrets.js';

const IV_BYTES = 12;
const TAG_BYTES = 16;

/** What a worker needs to send one message. Never written to the outbox table; in Redis it exists only sealed. */
export interface MessageContent {
  email?: { subject: string; text: string; html: string };
  sms?: string;
}

export const sealKey = (pepper: string): Buffer => deriveKey(pepper, 'notification-queue');

/** AES-256-GCM over the content, bound to the outbox row id: a sealed value copied to another job does not open. */
export function sealContent(key: Buffer, rowId: string, content: MessageContent): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(Buffer.from(rowId));
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(content), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64url');
}

/** Returns the content, or null when the value was changed, belongs to another row or was sealed with another key. */
export function openContent(key: Buffer, rowId: string, sealed: string): MessageContent | null {
  try {
    const raw = Buffer.from(sealed, 'base64url');
    if (raw.length <= IV_BYTES + TAG_BYTES) return null;
    const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(0, IV_BYTES), { authTagLength: TAG_BYTES });
    decipher.setAAD(Buffer.from(rowId));
    decipher.setAuthTag(raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
    const plain = Buffer.concat([decipher.update(raw.subarray(IV_BYTES + TAG_BYTES)), decipher.final()]).toString('utf8');
    return JSON.parse(plain) as MessageContent;
  } catch {
    return null;
  }
}
