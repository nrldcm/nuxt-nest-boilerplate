import { REDACTED, createRedactor, isSensitiveKey, secretsFromEnvironment } from './log-redaction.js';

const redactor = createRedactor({ secrets: [] });
const JWT = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U';

describe('isSensitiveKey', () => {
  it.each([
    'password', 'newPassword', 'current_password', 'passwd', 'secret', 'clientSecret', 'accessToken', 'refresh_token', 'x-api-key', 'apiKey',
    'authorization', 'Authorization', 'cookie', 'set-cookie', 'code', 'otp', 'otpCode', 'pin', 'x-signature', 'privateKey', 'x-csrf-token',
    'x-device-id', 'x-step-up', 'JWT_ACCESS_SECRET', 'METRICS_TOKEN', 'mfaCode', 'recoveryCode', 'body', 'rawBody', 'requestBody', 'responseBody', 'headers',
  ])('treats %s as sensitive', (key) => {
    expect(isSensitiveKey(key)).toBe(true);
  });

  it.each(['statusCode', 'method', 'path', 'route', 'requestId', 'durationMs', 'ip', 'userId', 'userAgent', 'context', 'message', 'postcode'])('keeps %s', (key) => {
    expect(isSensitiveKey(key)).toBe(false);
  });
});

describe('redactor.text', () => {
  it('removes bearer tokens, basic credentials and JWTs', () => {
    expect(redactor.text(`Authorization: Bearer abc.def-123_456`)).toBe(`Authorization: ${REDACTED}`);
    expect(redactor.text('sent Bearer abcdefgh12345678 to upstream')).toBe(`sent Bearer ${REDACTED} to upstream`);
    expect(redactor.text('header Basic dXNlcjpwYXNzd29yZDEyMzQ1Ng== set')).toBe(`header Basic ${REDACTED} set`);
    const text = redactor.text(`token was ${JWT} and again ${JWT}`);
    expect(text).not.toContain('eyJ');
    expect(text).toContain(REDACTED);
  });

  it('removes cookies and authorization headers to the end of the line, quoted values only to their end', () => {
    expect(redactor.text('Cookie: sid=abc; theme=dark')).toBe(`Cookie: ${REDACTED}`);
    expect(redactor.text('Set-Cookie: sid=abc; HttpOnly; Secure')).toBe(`Set-Cookie: ${REDACTED}`);
    expect(redactor.text('{"cookie":"sid=abc","ok":true}')).toBe(`{"cookie":${REDACTED},"ok":true}`);
  });

  it('removes one-time codes in sentences and in key=value form', () => {
    expect(redactor.text('Your verification code is 123456')).toBe(`Your verification code is ${REDACTED}`);
    expect(redactor.text('otp: 482913 sent')).toBe(`otp: ${REDACTED} sent`);
    expect(redactor.text('{"code":"654321"}')).toBe(`{"code":"${REDACTED}"}`);
    expect(redactor.text('one-time code=00112233')).toBe(`one-time code=${REDACTED}`);
    expect(redactor.text('PIN 4821')).toBe(`PIN ${REDACTED}`);
  });

  it('keeps the numbers that are not codes', () => {
    expect(redactor.text('error code: 404, statusCode=500, 12 rows in 3500ms')).toBe('error code: 404, statusCode=500, 12 rows in 3500ms');
  });

  it('removes named values in text, JSON and URLs', () => {
    expect(redactor.text('password=hunter2&name=ana')).toBe(`password=${REDACTED}&name=ana`);
    expect(redactor.text('{"password":"hunter2","user":"ana"}')).toBe(`{"password":"${REDACTED}","user":"ana"}`);
    expect(redactor.text('GET /verify?token=abc123xyz&x=1')).toBe(`GET /verify?token=${REDACTED}&x=1`);
    expect(redactor.text('api_key: sk-123456')).toBe(`api_key: ${REDACTED}`);
    expect(redactor.text('connect postgres://admin:s3cret@db:5432/app failed')).toBe(`connect postgres://admin:${REDACTED}@db:5432/app failed`);
  });

  it('removes the secret values it was given, wherever they appear', () => {
    const withSecrets = createRedactor({ secrets: ['correct-horse-battery', 'short'] });
    expect(withSecrets.text('x correct-horse-battery y correct-horse-battery')).toBe(`x ${REDACTED} y ${REDACTED}`);
    // Very short values are not secrets worth hiding; they would damage ordinary words.
    expect(withSecrets.text('a short text')).toBe('a short text');
  });

  it('finds the secrets in the environment by the name of the variable', () => {
    const found = secretsFromEnvironment({
      JWT_ACCESS_SECRET: 'jwt-secret-value-0123456789',
      DB_PASSWORD: 'db-password-value',
      REQUEST_SIGNING_KEYS: 'k1:signing-secret-value-aaaaaaaa,k2:another-signing-secret-bbbbbbbb',
      PORT: '3000',
      HOST: 'localhost-and-long',
      SHORT_TOKEN: 'abc',
    });
    expect(found).toEqual(expect.arrayContaining(['jwt-secret-value-0123456789', 'db-password-value', 'signing-secret-value-aaaaaaaa', 'another-signing-secret-bbbbbbbb']));
    expect(found).not.toContain('3000');
    expect(found).not.toContain('localhost-and-long');
    expect(found).not.toContain('abc');
  });

  it('shortens very long text', () => {
    const text = redactor.text('x'.repeat(10_000));
    expect(text.length).toBeLessThan(4_100);
    expect(text).toContain('more characters');
  });
});

describe('redactor.value', () => {
  it('replaces the value of a sensitive key at any depth, and cleans the text of the others', () => {
    const cleaned = redactor.value({
      user: 'ana',
      password: 'hunter2',
      nested: { refreshToken: 'abc', list: [{ otp: '123456', note: 'Bearer abcdefghij1234' }] },
      headers: { authorization: 'Bearer x' },
      body: { email: 'a@b.c' },
      message: `got ${JWT}`,
    });
    expect(cleaned).toEqual({
      user: 'ana',
      password: REDACTED,
      nested: { refreshToken: REDACTED, list: [{ otp: REDACTED, note: `Bearer ${REDACTED}` }] },
      headers: REDACTED,
      body: REDACTED,
      message: `got ${REDACTED}`,
    });
  });

  it('does not change what it was given', () => {
    const input = { password: 'hunter2', nested: { token: 'x' } };
    redactor.value(input);
    expect(input).toEqual({ password: 'hunter2', nested: { token: 'x' } });
  });

  it('turns errors into plain objects without leaking secrets from their text', () => {
    const error = new Error('failed with Bearer abcdefghij1234', { cause: new Error('inner password=hunter2') });
    const cleaned = redactor.value(error) as { name: string; message: string; stack: string; cause: { message: string } };
    expect(cleaned.name).toBe('Error');
    expect(cleaned.message).toBe(`failed with Bearer ${REDACTED}`);
    expect(cleaned.stack).not.toContain('abcdefghij1234');
    expect(cleaned.cause.message).toBe(`inner password=${REDACTED}`);
  });

  it('survives cycles, deep objects, big arrays, getters that throw and values JSON cannot hold', () => {
    const cycle: Record<string, unknown> = { name: 'loop' };
    cycle.self = cycle;
    const deep = { a: { b: { c: { d: { e: { f: { g: 1 } } } } } } };
    const hostile = {
      get boom(): string {
        throw new Error('no');
      },
    };
    expect(() => JSON.stringify(redactor.value({ cycle, deep, hostile, big: 10n, list: new Array(500).fill(1), fn: () => 1, buf: Buffer.alloc(8), when: new Date(0) }))).not.toThrow();
    const cleaned = redactor.value({ cycle, list: new Array(500).fill(1), big: 10n, buf: Buffer.alloc(8), when: new Date(0) }) as Record<string, unknown>;
    expect((cleaned.cycle as Record<string, unknown>).self).toBe('[Circular]');
    expect(cleaned.list).toHaveLength(100);
    expect(cleaned).toMatchObject({ big: '10', buf: '[binary 8 bytes]', when: '1970-01-01T00:00:00.000Z' });
  });
});
