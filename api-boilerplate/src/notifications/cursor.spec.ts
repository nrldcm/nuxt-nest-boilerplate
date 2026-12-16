import { ApiException } from '../common/http/api-exception.js';
import { CursorCodec } from './cursor.js';

const codec = new CursorCodec(Buffer.alloc(32, 7));
const position = { createdAt: new Date('2026-01-02T03:04:05.678Z'), id: '0b9f7c5e-1111-4222-8333-444455556666' };

describe('CursorCodec', () => {
  it('round-trips a position', () => {
    expect(codec.decode('u1', codec.encode('u1', position))).toEqual(position);
  });

  it('is stable for the same input', () => {
    expect(codec.encode('u1', position)).toBe(codec.encode('u1', position));
  });

  it('is opaque: no id or date in clear text', () => {
    const cursor = codec.encode('u1', position);
    expect(cursor).not.toContain(position.id);
    expect(cursor).not.toContain('2026');
  });

  it('rejects an edited payload', () => {
    const [payload, signature] = codec.encode('u1', position).split('.');
    const forged = Buffer.from(JSON.stringify([position.createdAt.getTime() - 1, position.id])).toString('base64url');
    expect(() => codec.decode('u1', `${forged}.${signature}`)).toThrow(ApiException);
    expect(() => codec.decode('u1', `${payload}.${signature}x`)).toThrow(ApiException);
  });

  it('rejects a cursor from another user or another key', () => {
    const cursor = codec.encode('u1', position);
    expect(() => codec.decode('u2', cursor)).toThrow(ApiException);
    expect(() => new CursorCodec(Buffer.alloc(32, 9)).decode('u1', cursor)).toThrow(ApiException);
  });

  it.each(['', 'abc', 'a.b.c', '.', 'a.'])('rejects garbage %j with 400 invalid_cursor', (cursor) => {
    try {
      codec.decode('u1', cursor);
      throw new Error('expected a failure');
    } catch (error) {
      expect(error).toBeInstanceOf(ApiException);
      expect((error as ApiException).getStatus()).toBe(400);
    }
  });
});
