import { randomBytes } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import {
  NonceCache,
  canonicalString,
  captureRawBody,
  parseSigningKeys,
  requestSigningMiddleware,
  sha256Hex,
  signRequest,
  verifySignature,
  type SignatureFailure,
  type SignRequestInput,
  type SigningKey,
} from './request-signing.js';
import { currentRequest, runWithRequestContext } from '../request-context.js';

const SECRET = Buffer.from(Array.from({ length: 32 }, (_, i) => i)).toString('base64url');
const NONCE = Buffer.from(Array.from({ length: 16 }, (_, i) => i)).toString('base64url');
const NOW = 1_700_000_000_000;
const BODY = '{"email":"a@example.com"}';
const RESPONSE_KEY = 'eyJrdHkiOiJFQyJ9';

describe('test vectors (docs/request-signing.md)', () => {
  it('signs a request with a body, request id and response key', () => {
    const { canonical, headers } = signRequest({
      method: 'post',
      target: '/api/v1/users?page=2',
      body: BODY,
      requestId: 'req-0123456789',
      responseKey: RESPONSE_KEY,
      kid: 'k1',
      secret: SECRET,
      now: NOW,
      nonce: NONCE,
    });
    expect(canonical).toBe(
      [
        'v1',
        'POST',
        '/api/v1/users?page=2',
        '1700000000',
        NONCE,
        'req-0123456789',
        RESPONSE_KEY,
        '7f777fc16f227ee680879e727d3570771de182ef1de65af190f52b4dc878e6ed',
      ].join('\n'),
    );
    expect(headers).toEqual({
      'X-Signature-Key-Id': 'k1',
      'X-Signature-Timestamp': '1700000000',
      'X-Signature-Nonce': NONCE,
      'X-Signature': 'oTIXmAUOTs3e_kXRycaImJcro9WQ1Xb8wM6FYGKlG9E',
    });
  });

  it('signs a request without a body, request id or response key', () => {
    const { canonical, headers } = signRequest({ method: 'GET', target: '/api/v1/auth/me', kid: 'k1', secret: SECRET, now: NOW, nonce: NONCE });
    expect(canonical.split('\n')).toEqual([
      'v1',
      'GET',
      '/api/v1/auth/me',
      '1700000000',
      NONCE,
      '',
      '',
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    ]);
    expect(headers['X-Signature']).toBe('5eQxZDEuome1yxiDJmxX471f6WRQrbHMrzA4gNH1l18');
  });
});

describe('canonicalString', () => {
  it('joins the lines with LF and no trailing newline', () => {
    const value = canonicalString({ method: 'delete', target: '/a?b=1', timestamp: '1', nonce: 'n', bodyHash: sha256Hex(undefined) });
    expect(value.endsWith('\n')).toBe(false);
    expect(value.split('\n')).toHaveLength(8);
    expect(value.split('\n').slice(0, 2)).toEqual(['v1', 'DELETE']);
  });
});

describe('parseSigningKeys', () => {
  it('parses several pairs', () => {
    const keys = parseSigningKeys(` k1:${SECRET} , k-2:${randomBytes(40).toString('base64url')},`);
    expect(keys.map((key) => key.kid)).toEqual(['k1', 'k-2']);
    expect(keys[0]!.secret).toHaveLength(32);
    expect(keys[1]!.secret).toHaveLength(40);
  });

  it('returns nothing for an empty list', () => {
    expect(parseSigningKeys('')).toEqual([]);
  });

  it.each([
    ['no secret', 'k1'],
    ['empty secret', 'k1:'],
    ['short secret', `k1:${randomBytes(31).toString('base64url')}`],
    ['not base64url', 'k1:' + '+'.repeat(50)],
    ['bad kid', `bad kid:${SECRET}`],
    ['empty kid', `:${SECRET}`],
    ['long kid', `${'k'.repeat(33)}:${SECRET}`],
    ['duplicate kid', `k1:${SECRET},k1:${SECRET}`],
  ])('rejects %s', (_name, raw) => {
    expect(() => parseSigningKeys(raw)).toThrow();
  });
});

describe('NonceCache', () => {
  it('forgets a nonce after the TTL', () => {
    const cache = new NonceCache(60_000, 10);
    cache.add('a', 0);
    expect(cache.has('a', 59_999)).toBe(true);
    expect(cache.has('a', 60_000)).toBe(false);
  });

  it('drops expired entries and stays bounded', () => {
    const cache = new NonceCache(60_000, 3);
    cache.add('a', 0);
    cache.add('b', 1);
    cache.add('c', 2);
    cache.add('d', 3);
    expect(cache.size).toBe(3);
    expect(cache.has('a', 3)).toBe(false);
    expect(cache.has('d', 3)).toBe(true);
    cache.add('e', 70_000);
    expect(cache.size).toBe(1);
  });
});

describe('verifySignature', () => {
  const keys = new Map([['k1', Buffer.from(SECRET, 'base64url')]]);
  const sign = (overrides: Partial<SignRequestInput> = {}) =>
    signRequest({ method: 'POST', target: '/api/v1/users?page=2', body: BODY, requestId: 'req-0123456789', kid: 'k1', secret: SECRET, now: NOW, ...overrides });

  const check = (
    signed = sign(),
    { nowMs = NOW, nonces = new NonceCache(), keyMap = keys, ...over }: { nowMs?: number; nonces?: NonceCache; keyMap?: Map<string, Buffer> } & Partial<Parameters<typeof verifySignature>[0]> = {},
  ): SignatureFailure | null =>
    verifySignature(
      {
        method: 'POST',
        target: '/api/v1/users?page=2',
        rawBody: Buffer.from(BODY),
        requestId: 'req-0123456789',
        responseKey: undefined,
        keyId: signed.headers['X-Signature-Key-Id'],
        timestamp: signed.headers['X-Signature-Timestamp'],
        nonce: signed.headers['X-Signature-Nonce'],
        signature: signed.headers['X-Signature'],
        ...over,
      },
      keyMap,
      nonces,
      nowMs,
    );

  it('accepts a valid signature', () => {
    expect(check()).toBeNull();
  });

  it.each([
    ['keyId', undefined],
    ['timestamp', undefined],
    ['nonce', undefined],
    ['signature', undefined],
    ['keyId', 'bad kid!'],
    ['timestamp', '17e8'],
    ['timestamp', '-1'],
    ['nonce', 'short'],
    ['signature', 'AAAA'],
    ['signature', 'A'.repeat(43)],
  ] as const)('rejects a missing or malformed %s (%s)', (field, value) => {
    expect(check(sign(), { [field]: value })).toBe(field === 'signature' && value === 'A'.repeat(43) ? 'mismatch' : 'malformed');
  });

  it('rejects a signature with non-canonical trailing bits', () => {
    const signed = sign();
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const signature = signed.headers['X-Signature']!;
    const alias = signature.slice(0, -1) + alphabet[alphabet.indexOf(signature.slice(-1)) + 1]!;
    expect(Buffer.from(alias, 'base64url').equals(Buffer.from(signature, 'base64url'))).toBe(true);
    expect(check(signed, { signature: alias })).toBe('malformed');
  });

  it('rejects an unknown key id', () => {
    expect(check(sign({ kid: 'k9' }))).toBe('unknown_key');
  });

  it('rejects a wrong secret', () => {
    expect(check(sign({ secret: randomBytes(32).toString('base64url') }))).toBe('mismatch');
  });

  it('accepts either key during rotation', () => {
    const second = randomBytes(32).toString('base64url');
    const both = new Map([...keys, ['k2', Buffer.from(second, 'base64url')]]);
    expect(check(sign({ kid: 'k1' }), { keyMap: both })).toBeNull();
    expect(check(sign({ kid: 'k2', secret: second }), { keyMap: both })).toBeNull();
    expect(check(sign({ kid: 'k1', secret: second }), { keyMap: both })).toBe('mismatch');
  });

  describe('clock skew', () => {
    it.each([
      [-30_000, null],
      [30_000, null],
      [-31_000, 'timestamp'],
      [31_000, 'timestamp'],
      [-3_600_000, 'timestamp'],
    ] as const)('server clock off by %i ms gives %s', (offset, expected) => {
      expect(check(sign(), { nowMs: NOW + offset })).toBe(expected);
    });
  });

  describe('replay', () => {
    it('rejects the same nonce while it is remembered, even when the signature is valid again', () => {
      const nonces = new NonceCache();
      expect(check(sign({ nonce: NONCE }), { nonces })).toBeNull();
      expect(check(sign({ nonce: NONCE }), { nonces, nowMs: NOW + 10_000 })).toBe('replay');
      expect(check(sign({ nonce: NONCE }), { nonces, nowMs: NOW + 29_000 })).toBe('replay');
    });

    it('accepts the nonce again after 60 s (when the timestamp is fresh)', () => {
      const nonces = new NonceCache();
      expect(check(sign({ nonce: NONCE }), { nonces })).toBeNull();
      expect(check(sign({ nonce: NONCE, now: NOW + 61_000 }), { nonces, nowMs: NOW + 61_000 })).toBeNull();
    });

    it('does not burn the nonce when the signature is wrong', () => {
      const nonces = new NonceCache();
      expect(check(sign({ nonce: NONCE }), { nonces, rawBody: Buffer.from('{}') })).toBe('mismatch');
      expect(nonces.size).toBe(0);
      expect(check(sign({ nonce: NONCE }), { nonces })).toBeNull();
    });
  });

  describe('tampering', () => {
    it('hashes the raw bytes: any whitespace change breaks the signature', () => {
      expect(check(sign(), { rawBody: Buffer.from('{"email": "a@example.com"}') })).toBe('mismatch');
      expect(check(sign(), { rawBody: Buffer.from(`${BODY}\n`) })).toBe('mismatch');
      expect(check(sign(), { rawBody: Buffer.from(JSON.stringify(JSON.parse(BODY), null, 2)) })).toBe('mismatch');
    });

    it('detects a body added to or removed from the request', () => {
      expect(check(sign(), { rawBody: undefined })).toBe('mismatch');
      expect(check(sign({ body: undefined }))).toBe('mismatch');
    });

    it('detects a changed method, path or query string', () => {
      expect(check(sign(), { method: 'PUT' })).toBe('mismatch');
      expect(check(sign(), { target: '/api/v1/roles?page=2' })).toBe('mismatch');
      expect(check(sign(), { target: '/api/v1/users?page=3' })).toBe('mismatch');
      expect(check(sign(), { target: '/api/v1/users?page=2&limit=1' })).toBe('mismatch');
      expect(check(sign(), { target: '/api/v1/users' })).toBe('mismatch');
      expect(check(sign(), { target: '/api/v1/users?page=%32' })).toBe('mismatch');
    });

    it('detects a changed request id or response key', () => {
      expect(check(sign(), { requestId: 'req-other-0001' })).toBe('mismatch');
      expect(check(sign(), { responseKey: RESPONSE_KEY })).toBe('mismatch');
      expect(check(sign({ responseKey: RESPONSE_KEY }), { responseKey: 'eyJrdHkiOiJPS1AifQ' })).toBe('mismatch');
      expect(check(sign({ responseKey: RESPONSE_KEY }), { responseKey: RESPONSE_KEY })).toBeNull();
    });
  });
});

describe('requestSigningMiddleware', () => {
  const keys: SigningKey[] = parseSigningKeys(`k1:${SECRET}`);

  function build(mode: 'off' | 'required', now = () => NOW) {
    const app = express();
    app.use((req, res, next) => {
      res.setHeader('X-Request-Id', req.header('x-request-id') ?? 'generated-id-1');
      next();
    });
    app.use(express.json({ verify: captureRawBody }));
    app.use(requestSigningMiddleware({ mode, keys, now }));
    app.all(/.*/, (req, res) => void res.json({ ok: true, body: req.body }));
    return app;
  }

  it('lets everything through when off', async () => {
    await request(build('off')).get('/api/v1/users').expect(200);
  });

  it('answers every failure with the same 401 body', async () => {
    const app = build('required');
    const good = signRequest({ method: 'GET', target: '/api/v1/users', kid: 'k1', secret: SECRET, now: NOW, requestId: 'req-000000001' });
    const bad = [
      {},
      { ...good.headers, 'X-Signature-Key-Id': 'k9' },
      { ...good.headers, 'X-Signature-Timestamp': '1' },
      { ...good.headers, 'X-Signature': 'A'.repeat(43) },
      { ...good.headers, 'X-Signature': 'nope' },
    ];
    const bodies = [];
    for (const headers of bad) {
      const res = await request(app).get('/api/v1/users').set('X-Request-Id', 'req-000000001').set(headers).expect(401);
      bodies.push({ ...res.body, timestamp: undefined });
    }
    expect(bodies[0]).toEqual({
      statusCode: 401,
      error: 'Unauthorized',
      message: 'Invalid request signature',
      errorCode: 'invalid_signature',
      requestId: 'req-000000001',
    });
    for (const body of bodies) expect(body).toEqual(bodies[0]);
  });

  it('accepts a signed request and rejects its replay', async () => {
    const app = build('required');
    const body = JSON.stringify({ a: 1 });
    const { headers } = signRequest({ method: 'POST', target: '/api/v1/x?y=1', body, kid: 'k1', secret: SECRET, now: NOW, requestId: 'req-000000002' });
    const send = () => request(app).post('/api/v1/x?y=1').set('Content-Type', 'application/json').set('X-Request-Id', 'req-000000002').set(headers).send(body);
    expect((await send().expect(200)).body.body).toEqual({ a: 1 });
    await send().expect(401);
  });

  it.each(['/api/health', '/API/Health/ready', '/api/metrics', '/api/metrics/', '/docs', '/DOCS/openapi.json', '/docs-json'])(
    'exempts %s',
    async (path) => {
      await request(build('required')).get(path).expect(200);
    },
  );

  it.each(['/api/healthz', '/api/metricsx', '/api/v1/health', '/documents'])('does not exempt %s', async (path) => {
    await request(build('required')).get(path).expect(401);
  });

  it('marks a verified request as signed on its context, and an unsigned one never', async () => {
    const app = express();
    app.use((req, _res, next) => runWithRequestContext({ requestId: 'req-000000003', ip: '1.1.1.1', userAgent: null }, next));
    app.use(express.json({ verify: captureRawBody }));
    app.use(requestSigningMiddleware({ mode: 'required', keys, now: () => NOW }));
    app.get(/.*/, (_req, res) => void res.json({ signed: currentRequest()?.signed ?? false }));
    const { headers } = signRequest({ method: 'GET', target: '/api/v1/x', kid: 'k1', secret: SECRET, now: NOW, requestId: 'req-000000003' });
    expect((await request(app).get('/api/v1/x').set('X-Request-Id', 'req-000000003').set(headers).expect(200)).body).toEqual({ signed: true });
    await request(app).get('/api/v1/x').expect(401);
    await request(app).get('/api/health').expect(200, { signed: false });
  });

  it('does not sign preflight requests', async () => {
    await request(build('required')).options('/api/v1/users').expect(200);
  });
});
