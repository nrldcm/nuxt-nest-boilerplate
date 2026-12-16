import { createHmac } from 'node:crypto';
import { safeEqual } from '../common/crypto/secrets.js';
import { ApiException } from '../common/http/api-exception.js';

export interface CursorPosition {
  createdAt: Date;
  id: string;
}

const invalid = () => new ApiException(400, 'invalid_cursor', 'Invalid cursor');

/** Opaque keyset cursor: base64url([epoch ms, id]) plus an HMAC bound to the owner, so it can't be edited or moved to another user. */
export class CursorCodec {
  constructor(private readonly key: Buffer) {}

  private sign(userId: string, payload: string): string {
    return createHmac('sha256', this.key).update(`${userId}.${payload}`).digest('base64url');
  }

  encode(userId: string, position: CursorPosition): string {
    const payload = Buffer.from(JSON.stringify([position.createdAt.getTime(), position.id])).toString('base64url');
    return `${payload}.${this.sign(userId, payload)}`;
  }

  decode(userId: string, cursor: string): CursorPosition {
    const [payload, signature, extra] = cursor.split('.');
    if (!payload || !signature || extra !== undefined || !safeEqual(signature, this.sign(userId, payload))) throw invalid();
    try {
      const [ms, id] = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as [unknown, unknown];
      if (typeof ms !== 'number' || !Number.isFinite(ms) || typeof id !== 'string' || id.length > 36) throw invalid();
      return { createdAt: new Date(ms), id };
    } catch {
      throw invalid();
    }
  }
}
