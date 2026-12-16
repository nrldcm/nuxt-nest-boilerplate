import { generateKeyPairSync, randomUUID, type KeyObject } from 'node:crypto';
import type { Response as SuperResponse } from 'supertest';
import { decryptCompact, encryptCompact, toBase64Url } from '../../dist/common/crypto/jwe.js';
import { ADMIN, bearer, createTestApp, type TestApp } from '../app.js';
import { adminToken, flushAuditLogs, waitFor } from './helpers.js';

interface ClientKey {
  kid: string;
  privateKey: KeyObject;
  header: string;
}

function newClientKey(kid = `k${randomUUID().replaceAll('-', '').slice(0, 20)}`): ClientKey {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const { x, y } = publicKey.export({ format: 'jwk' });
  return { kid, privateKey, header: toBase64Url(JSON.stringify({ kty: 'EC', crv: 'P-256', x, y, kid })) };
}

const asText = (response: SuperResponse, callback: (error: Error | null, body: string) => void) => {
  const res = response as unknown as NodeJS.ReadableStream;
  let data = '';
  res.setEncoding('utf8');
  res.on('data', (chunk: string) => (data += chunk));
  res.on('end', () => callback(null, data));
};

describe('response encryption', () => {
  let t: TestApp;
  let strict: TestApp;
  const key = newClientKey();

  beforeAll(async () => {
    t = await createTestApp({ RESPONSE_ENCRYPTION: 'optional' });
    strict = await createTestApp({ RESPONSE_ENCRYPTION: 'required', CORS_ORIGINS: ['https://app.example'] });
  });
  afterAll(async () => {
    await t.close();
    await strict.close();
  });

  const encrypted = (app: TestApp, method: 'get' | 'post', path: string, client = key, requestId: string = randomUUID()) =>
    app
      .http()
      [method](path)
      .set('X-Response-Key', client.header)
      .set('X-Request-Id', requestId)
      .buffer(true)
      .parse(asText);

  const open = (res: SuperResponse, client = key) => decryptCompact(res.body as string, client.privateKey);

  describe('optional mode', () => {
    it('stays plain JSON without the header', async () => {
      const res = await t.http().get('/api/v1/nowhere').expect(404);
      expect(res.headers['content-type']).toContain('application/json');
      expect(res.headers['vary']).toContain('X-Response-Key');
      expect(res.body.statusCode).toBe(404);
    });

    it('encrypts success bodies that decrypt to exactly the plain body', async () => {
      const token = await adminToken(t);
      const plain = await t.http().get('/api/v1/auth/me').set(bearer(token)).expect(200);
      const rid = randomUUID();
      const res = await encrypted(t, 'get', '/api/v1/auth/me', key, rid).set(bearer(token)).expect(200);

      expect(res.headers['content-type']).toBe('application/jose; charset=utf-8');
      expect(res.headers['vary']).toContain('X-Response-Key');
      expect(res.headers['x-request-id']).toBe(rid);
      expect(Number(res.headers['content-length'])).toBe(Buffer.byteLength(res.body as string));
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.headers['content-security-policy']).toBeDefined();

      const { plaintext, header } = open(res);
      expect(JSON.parse(plaintext)).toEqual(plain.body);
      expect(header).toMatchObject({ alg: 'ECDH-ES', enc: 'A256GCM', kid: key.kid, cty: 'json', rid });
      expect(Math.abs((header.iat as number) - Date.now() / 1000)).toBeLessThan(120);
    });

    it('encrypts POST responses with the status the route chose', async () => {
      const rid = randomUUID();
      const res = await encrypted(t, 'post', '/api/v1/auth/login', key, rid)
        .send({ email: ADMIN.email, password: ADMIN.password })
        .expect(200);
      const body = JSON.parse(open(res).plaintext) as { accessToken: string; refreshToken: string };
      expect(body.accessToken).toEqual(expect.any(String));
      expect(open(res).header.rid).toBe(rid);
    });

    it('encrypts error bodies, requestId included', async () => {
      const unauthorized = await encrypted(t, 'get', '/api/v1/users', key, 'req-unauth-0001').expect(401);
      const error = open(unauthorized);
      expect(error.header.rid).toBe('req-unauth-0001');
      expect(JSON.parse(error.plaintext)).toMatchObject({ statusCode: 401, requestId: 'req-unauth-0001' });

      const missing = await encrypted(t, 'get', '/api/v1/nowhere', key, 'req-404-000001').expect(404);
      expect(JSON.parse(open(missing).plaintext)).toMatchObject({ statusCode: 404, error: 'Not Found', requestId: 'req-404-000001' });

      const malformed = await encrypted(t, 'post', '/api/v1/auth/login', key)
        .set('Content-Type', 'application/json')
        .send('{"email": oops')
        .expect(400);
      expect(JSON.parse(open(malformed).plaintext)).toMatchObject({ statusCode: 400, message: 'Malformed JSON body' });
    });

    it('uses a fresh ephemeral key and IV for every response', async () => {
      const token = await adminToken(t);
      const responses = await Promise.all(
        [0, 1, 2].map(() => encrypted(t, 'get', '/api/v1/auth/me').set(bearer(token)).expect(200)),
      );
      const epks = new Set(responses.map((res) => open(res).header.epk.x));
      const ivs = new Set(responses.map((res) => (res.body as string).split('.')[2]));
      expect(epks.size).toBe(3);
      expect(ivs.size).toBe(3);
    });

    it('echoes the kid of whichever key was sent, and only that key can decrypt', async () => {
      const token = await adminToken(t);
      const other = newClientKey();
      const res = await encrypted(t, 'get', '/api/v1/auth/me', other).set(bearer(token)).expect(200);
      expect(open(res, other).header.kid).toBe(other.kid);
      expect(() => open(res, key)).toThrow();
    });

    it('does not accept a tampered response', async () => {
      const token = await adminToken(t);
      const res = await encrypted(t, 'get', '/api/v1/auth/me').set(bearer(token)).expect(200);
      const parts = (res.body as string).split('.');
      parts[3] = (parts[3]!.startsWith('A') ? 'B' : 'A') + parts[3]!.slice(1);
      expect(() => decryptCompact(parts.join('.'), key.privateKey)).toThrow();
    });

    it.each([
      ['not base64url', '***'],
      ['not JSON', toBase64Url('hello')],
      ['a private key', toBase64Url(JSON.stringify({ kty: 'EC', crv: 'P-256', x: 'A'.repeat(43), y: 'A'.repeat(43), d: 'A'.repeat(43), kid: 'abcdefgh12' }))],
      ['too long', 'A'.repeat(1025)],
    ])('answers an invalid key (%s) with a plain 400', async (_name, header) => {
      const res = await t.http().get('/api/v1/auth/me').set('X-Response-Key', header).set('X-Request-Id', 'req-badkey-0001').expect(400);
      expect(res.headers['content-type']).toContain('application/json');
      expect(res.body).toMatchObject({
        statusCode: 400,
        errorCode: 'invalid_response_key',
        requestId: 'req-badkey-0001',
        timestamp: expect.any(String),
      });
    });

    it('keeps health, metrics and docs plain even with a key', async () => {
      for (const path of ['/api/health', '/api/health/ready', '/api/metrics', '/docs/openapi.json']) {
        const res = await t.http().get(path).set('X-Response-Key', key.header).expect(200);
        expect(res.headers['content-type'], path).not.toContain('jose');
      }
      await t.http().get('/api/health').set('X-Response-Key', '***').expect(200);
    });

    it('keeps 204 responses empty', async () => {
      const login = await t.http().post('/api/v1/auth/login').send({ email: ADMIN.email, password: ADMIN.password }).expect(200);
      const res = await encrypted(t, 'post', '/api/v1/auth/logout')
        .send({ refreshToken: login.body.refreshToken })
        .expect(204);
      expect(res.headers['content-type']).toBeUndefined();
      expect(res.text ?? res.body).toBeFalsy();
    });

    it('does not store the key in the request audit log', async () => {
      const token = await adminToken(t);
      const rid = randomUUID();
      await encrypted(t, 'get', '/api/v1/auth/me', key, rid).set(bearer(token)).expect(200);
      const entry = await waitFor(async () => {
        await flushAuditLogs(t);
        const res = await t.http().get('/api/v1/audit-logs').query({ requestId: rid }).set(bearer(token)).expect(200);
        return res.body.items[0] as { statusCode: number; headers: Record<string, string>; responseBytes: number | null } | undefined;
      });
      expect(entry.statusCode).toBe(200);
      expect(entry.headers).not.toHaveProperty('x-response-key');
      expect(entry.headers['x-request-id']).toBe(rid);
      expect(entry.responseBytes).toBeGreaterThan(300);
    });

    it('records encrypted requests in the metrics', async () => {
      const token = await adminToken(t);
      await encrypted(t, 'get', '/api/v1/auth/me').set(bearer(token)).expect(200);
      const metrics = await t.http().get('/api/metrics').expect(200);
      expect(metrics.text).toMatch(/http_requests_total\{method="GET",route="\/api\/v1\/auth\/me",status="200"\} \d+/);
    });
  });

  describe('required mode', () => {
    it('rejects /api/v1 requests without a key, in plain JSON', async () => {
      const res = await strict.http().get('/api/v1/auth/me').set('X-Request-Id', 'req-required-01').expect(400);
      expect(res.headers['content-type']).toContain('application/json');
      expect(res.body).toMatchObject({ statusCode: 400, errorCode: 'response_key_required', requestId: 'req-required-01' });
    });

    it.each(['/API/v1/users', '/Api/V1/users/', '/api/v1/users/'])('cannot be bypassed with the path %s', async (path) => {
      const res = await strict.http().get(path).expect(400);
      expect(res.body.errorCode).toBe('response_key_required');
    });

    it('rejects login without a key, so credentials never get a plain answer', async () => {
      const res = await strict.http().post('/api/v1/auth/login').send({ email: ADMIN.email, password: ADMIN.password }).expect(400);
      expect(res.body.errorCode).toBe('response_key_required');
      expect(res.body.accessToken).toBeUndefined();
    });

    it('serves encrypted responses when a key is sent', async () => {
      const login = await encrypted(strict, 'post', '/api/v1/auth/login').send({ email: ADMIN.email, password: ADMIN.password }).expect(200);
      const { accessToken } = JSON.parse(open(login).plaintext) as { accessToken: string };
      const me = await encrypted(strict, 'get', '/api/v1/auth/me').set(bearer(accessToken)).expect(200);
      expect(JSON.parse(open(me).plaintext)).toMatchObject({ email: ADMIN.email });
    });

    it('still rejects an invalid key', async () => {
      const res = await strict.http().get('/api/v1/auth/me').set('X-Response-Key', '***').expect(400);
      expect(res.body.errorCode).toBe('invalid_response_key');
    });

    it('leaves health, metrics, docs and preflight alone', async () => {
      await strict.http().get('/api/health').expect(200);
      await strict.http().get('/api/health/ready').expect(200);
      await strict.http().get('/api/metrics').expect(200);
      await strict.http().get('/docs/openapi.json').expect(200);
      const preflight = await strict
        .http()
        .options('/api/v1/auth/me')
        .set('Origin', 'https://app.example')
        .set('Access-Control-Request-Method', 'GET')
        .set('Access-Control-Request-Headers', 'authorization,x-response-key,x-request-id');
      expect(preflight.status).toBe(204);
      expect(preflight.headers['access-control-allow-origin']).toBe('https://app.example');
      expect(preflight.headers['access-control-allow-headers']).toMatch(/X-Response-Key/i);
    });

    it('lets a browser read the plain 400 (CORS headers are present)', async () => {
      const res = await strict.http().get('/api/v1/auth/me').set('Origin', 'https://app.example').expect(400);
      expect(res.headers['access-control-allow-origin']).toBe('https://app.example');
    });
  });

  describe('OpenAPI', () => {
    it('documents the optional X-Response-Key header on every /api/v1 operation', async () => {
      const res = await t.http().get('/docs/openapi.json').expect(200);
      const document = res.body as {
        info: { description: string };
        paths: Record<string, Record<string, { parameters?: { $ref?: string }[] }>>;
        components: { parameters: Record<string, { name: string; in: string; required: boolean }> };
      };
      expect(document.info.description).toContain('application/jose');
      expect(document.components.parameters['ResponseKey']).toMatchObject({ name: 'X-Response-Key', in: 'header', required: false });
      for (const [path, operations] of Object.entries(document.paths)) {
        for (const [method, operation] of Object.entries(operations)) {
          const documented = operation.parameters?.some((p) => p.$ref === '#/components/parameters/ResponseKey') ?? false;
          expect(documented, `${method.toUpperCase()} ${path}`).toBe(path.startsWith('/api/v1/'));
        }
      }
    });
  });

  describe('performance', () => {
    it('adds well under 1 ms per encrypted response', () => {
      const body = JSON.stringify({ items: Array.from({ length: 20 }, (_, i) => ({ id: randomUUID(), email: `user${i}@example.com`, firstName: 'Test' })) });
      const jwk = JSON.parse(Buffer.from(key.header, 'base64url').toString()) as Record<string, unknown>;
      for (let i = 0; i < 200; i++) encryptCompact(body, jwk, { cty: 'json', rid: 'warmup-0001', iat: 1 });
      const runs = 200;
      let perResponseMs = Infinity;
      for (let batch = 0; batch < 8; batch++) {
        const started = process.hrtime.bigint();
        for (let i = 0; i < runs; i++) encryptCompact(body, jwk, { cty: 'json', rid: 'perf-run-0001', iat: 1 });
        perResponseMs = Math.min(perResponseMs, Number(process.hrtime.bigint() - started) / 1e6 / runs);
      }
      console.info(`response encryption: ${perResponseMs.toFixed(3)} ms per ${body.length}-byte response (best of 8 batches)`);
      expect(perResponseMs).toBeLessThan(1);
    });
  });
});
