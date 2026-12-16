import { createHash, createHmac, hkdfSync, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';

export const sha256Hex = (value: string): string => createHash('sha256').update(value).digest('hex');

/** HMAC-SHA256 over the parts, separated by a NUL so ("a","bc") and ("ab","c") differ. */
export const hmacHex = (key: string, ...parts: string[]): string => createHmac('sha256', key).update(parts.join('\0')).digest('hex');

export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) {
    timingSafeEqual(left, left);
    return false;
  }
  return timingSafeEqual(left, right);
}

export const randomToken = (bytes = 32): string => randomBytes(bytes).toString('base64url');

export const randomOtp = (): string => String(randomInt(0, 1_000_000)).padStart(6, '0');

export const deriveKey = (secret: string, info: string): Buffer =>
  Buffer.from(hkdfSync('sha256', secret, 'api-boilerplate', info, 32));
