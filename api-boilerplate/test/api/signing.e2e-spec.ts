import { generateKeyPairSync, randomBytes, randomUUID, type KeyObject } from 'node:crypto';
import type { Response as SuperResponse } from 'supertest';
import { decryptCompact, toBase64Url } from '../../dist/common/crypto/jwe.js';
import { parseSigningKeys, signRequest } from '../../dist/common/crypto/request-signing.js';
import { ADMIN, createTestApp, STRONG_PASSWORD, uniqueEmail, type TestApp } from '../app.js';
import { flushAuditLogs, waitFor } from './helpers.js';

const KID = 'e2e-1';
const SECRET = randomBytes(32).toString('base64url');
const OTHER_KID = 'e2e-2';
const OTHER_SECRET = randomBytes(32).toString('base64url');

type Method = 'get' | 'post' | 'patch' | 'delete';

interface Call {
  method: Method;
  path: string;
  body?: unknown;
  token?: string;
  requestId?: string;
  responseKey?: string;
  kid?: string;
  secret?: string;
  now?: number;
  nonce?: string;
}

interface ClientKey {
  privateKey: KeyObject;
  header: string;
}

function newClientKey(): ClientKey {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const { x, y } = publicKey.export({ format: 'jwk' });
  return { privateKey, header: toBase64Url(JSON.stringify({ kty: 'EC', crv: 'P-256', x, y, kid: 'signing-e2e-key' })) };
}

const asText = (response: SuperResponse, callback: (error: Error | null, body: string) => void) => {
  const res = response as unknown as NodeJS.ReadableStream;
  let data = '';
  res.setEncoding('utf8');
  res.on('data', (chunk: string) => (data += chunk));
  res.on('end', () => callback(null, data));
};

describe('request signing', () => {
  let t: TestApp;
  const client = newClientKey();

  beforeAll(async () => {
    t = await createTestApp({
      REQUEST_SIGNING: 'required',
      REQUEST_SIGNING_KEYS: parseSigningKeys(`${KID}:${SECRET},${OTHER_KID}:${OTHER_SECRET}`),
      RESPONSE_ENCRYPTION: 'optional',
      CORS_ORIGINS: ['http://localhost:5173'],
    });
  });
  afterAll(() => t.close());

  /** Signs `call` and sends it; `send` overrides what goes on the wire after signing. */
  const signed = (call: Call, send: { path?: string; body?: string | undefined; method?: Method } = {}) => {
    const body = call.body === undefined ? undefined : typeof call.body === 'string' ? call.body : JSON.stringify(call.body);
    const requestId = call.requestId ?? randomUUID();
    const { headers } = signRequest({
      method: call.method,
      target: call.path,
      body,
      requestId,
      responseKey: call.responseKey,
      kid: call.kid ?? KID,
      secret: call.secret ?? SECRET,
      ...(call.now !== undefined ? { now: call.now } : {}),
      ...(call.nonce !== undefined ? { nonce: call.nonce } : {}),
    });
    const wireBody = 'body' in send ? send.body : body;
    let req = t.http()[send.method ?? call.method](send.path ?? call.path).set('X-Request-Id', requestId).set(headers);
    if (call.token) req = req.set('Authorization', `Bearer ${call.token}`);
    if (call.responseKey) req = req.set('X-Response-Key', call.responseKey);
    if (wireBody !== undefined) req = req.set('Content-Type', 'application/json').send(wireBody);
    return req;
  };

  const expectInvalid = (res: SuperResponse, requestId?: string) => {
    expect(res.status).toBe(401);
    expect(res.body).toMatchObject({ statusCode: 401, error: 'Unauthorized', message: 'Invalid request signature', errorCode: 'invalid_signature' });
    expect(res.body.requestId).toEqual(requestId ?? expect.any(String));
    expect(res.headers['content-type']).toContain('application/json');
  };

  const adminLogin = async (): Promise<string> => {
    const res = await signed({ method: 'post', path: '/api/v1/auth/login', body: { email: ADMIN.email, password: ADMIN.password } }).expect(200);
    return (res.body as { accessToken: string }).accessToken;
  };

  it('rejects unsigned requests with a uniform 401', async () => {
    const res = await t.http().get('/api/v1/auth/me').set('X-Request-Id', 'req-unsigned-01');
    expectInvalid(res, 'req-unsigned-01');
    expect(res.body.timestamp).toEqual(expect.any(String));
    const login = await t.http().post('/api/v1/auth/login').send({ email: ADMIN.email, password: ADMIN.password });
    expectInvalid(login);
    expect(login.body.accessToken).toBeUndefined();
  });

  it('works for GET, POST, PATCH and DELETE', async () => {
    const token = await adminLogin();
    const email = uniqueEmail('signed');
    const created = await signed({
      method: 'post',
      path: '/api/v1/users',
      token,
      body: { email, password: STRONG_PASSWORD, firstName: 'Sig', lastName: 'Ned' },
    }).expect(201);
    const id = created.body.id as string;

    const fetched = await signed({ method: 'get', path: `/api/v1/users/${id}`, token }).expect(200);
    expect(fetched.body.email).toBe(email);

    const list = await signed({ method: 'get', path: '/api/v1/users?page=1&limit=5', token }).expect(200);
    expect(list.body.items.length).toBeGreaterThan(0);

    const patched = await signed({ method: 'patch', path: `/api/v1/users/${id}`, token, body: { firstName: 'Signed' } }).expect(200);
    expect(patched.body.firstName).toBe('Signed');

    await signed({ method: 'delete', path: `/api/v1/users/${id}`, token }).expect(204);
    await signed({ method: 'get', path: `/api/v1/users/${id}`, token }).expect(404);
  });

  it('accepts either key during rotation and rejects an unknown or mismatched one', async () => {
    await signed({ method: 'get', path: '/api/v1/auth/me', kid: OTHER_KID, secret: OTHER_SECRET }).expect(401);
    const token = await adminLogin();
    await signed({ method: 'get', path: '/api/v1/auth/me', token, kid: OTHER_KID, secret: OTHER_SECRET }).expect(200);
    expectInvalid(await signed({ method: 'get', path: '/api/v1/auth/me', token, kid: 'nope', secret: SECRET }));
    expectInvalid(await signed({ method: 'get', path: '/api/v1/auth/me', token, kid: KID, secret: OTHER_SECRET }));
  });

  it('rejects a replayed request', async () => {
    const token = await adminLogin();
    const call: Call = { method: 'get', path: '/api/v1/auth/me', token, nonce: randomBytes(16).toString('base64url'), requestId: 'req-replay-0001' };
    await signed(call).expect(200);
    expectInvalid(await signed(call), 'req-replay-0001');
    await signed({ ...call, nonce: randomBytes(16).toString('base64url') }).expect(200);
  });

  it('rejects a stale or future timestamp', async () => {
    const token = await adminLogin();
    expectInvalid(await signed({ method: 'get', path: '/api/v1/auth/me', token, now: Date.now() - 45_000 }));
    expectInvalid(await signed({ method: 'get', path: '/api/v1/auth/me', token, now: Date.now() + 45_000 }));
    await signed({ method: 'get', path: '/api/v1/auth/me', token, now: Date.now() - 20_000 }).expect(200);
  });

  describe('tampering', () => {
    it('rejects a changed body, including whitespace-only changes', async () => {
      const token = await adminLogin();
      const body = { firstName: 'Original' };
      const me = await signed({ method: 'get', path: '/api/v1/auth/me', token }).expect(200);
      const path = `/api/v1/users/${me.body.id as string}`;
      expectInvalid(await signed({ method: 'patch', path, token, body }, { body: JSON.stringify({ firstName: 'Tampered' }) }));
      expectInvalid(await signed({ method: 'patch', path, token, body }, { body: JSON.stringify(body, null, 1) }));
      expectInvalid(await signed({ method: 'patch', path, token, body }, { body: undefined }));
      expectInvalid(await signed({ method: 'patch', path, token }, { body: JSON.stringify(body) }));
    });

    it('rejects a changed path, query string or method', async () => {
      const token = await adminLogin();
      expectInvalid(await signed({ method: 'get', path: '/api/v1/users', token }, { path: '/api/v1/roles' }));
      expectInvalid(await signed({ method: 'get', path: '/api/v1/users?page=1', token }, { path: '/api/v1/users?page=2' }));
      expectInvalid(await signed({ method: 'get', path: '/api/v1/users?page=1', token }, { path: '/api/v1/users?page=1&limit=100' }));
      expectInvalid(await signed({ method: 'get', path: '/api/v1/users?page=1', token }, { path: '/api/v1/users' }));
      expectInvalid(await signed({ method: 'get', path: '/api/v1/users', token }, { path: '/API/v1/users' }));
      expectInvalid(await signed({ method: 'get', path: '/api/v1/users/', token }, { path: '/api/v1/users' }));
      expectInvalid(await signed({ method: 'get', path: '/api/v1/users', token }, { method: 'delete' }));
    });

    it('rejects a request id that differs from the signed one', async () => {
      const token = await adminLogin();
      const { headers } = signRequest({ method: 'GET', target: '/api/v1/auth/me', requestId: 'req-signed-0001', kid: KID, secret: SECRET });
      const res = await t.http().get('/api/v1/auth/me').set('Authorization', `Bearer ${token}`).set('X-Request-Id', 'req-swapped-0001').set(headers);
      expectInvalid(res, 'req-swapped-0001');
    });
  });

  it('serves health, metrics and docs unsigned, in any case', async () => {
    for (const path of ['/api/health', '/api/health/ready', '/API/Health', '/api/metrics', '/docs/openapi.json', '/DOCS/openapi.json']) {
      await t.http().get(path).expect(200);
    }
  });

  it('still answers unknown routes and preflight', async () => {
    expectInvalid(await t.http().get('/api/v1/nowhere'));
    const preflight = await t
      .http()
      .options('/api/v1/auth/me')
      .set('Origin', 'http://localhost:5173')
      .set('Access-Control-Request-Method', 'GET')
      .set('Access-Control-Request-Headers', 'x-signature,x-signature-key-id,x-signature-timestamp,x-signature-nonce');
    expect(preflight.status).toBe(204);
    expect(preflight.headers['access-control-allow-headers']).toMatch(/X-Signature-Key-Id.*X-Signature-Timestamp.*X-Signature-Nonce/i);
    expect(preflight.headers['access-control-allow-headers']).toMatch(/X-Signature(,|$)/i);
  });

  describe('with response encryption', () => {
    const open = (res: SuperResponse) => JSON.parse(decryptCompact(res.body as string, client.privateKey).plaintext) as Record<string, unknown>;
    const encrypted = (call: Call) => signed({ ...call, responseKey: client.header }).buffer(true).parse(asText);

    it('returns a signed, encrypted exchange', async () => {
      const login = await encrypted({ method: 'post', path: '/api/v1/auth/login', body: { email: ADMIN.email, password: ADMIN.password } }).expect(200);
      expect(login.headers['content-type']).toContain('application/jose');
      const token = open(login).accessToken as string;
      const me = await encrypted({ method: 'get', path: '/api/v1/auth/me', token }).expect(200);
      expect(open(me)).toMatchObject({ email: ADMIN.email });
    });

    it('encrypts the 401 to the response key', async () => {
      const res = await t
        .http()
        .get('/api/v1/auth/me')
        .set('X-Request-Id', 'req-enc-401-01')
        .set('X-Response-Key', client.header)
        .buffer(true)
        .parse(asText);
      expect(res.status).toBe(401);
      expect(res.headers['content-type']).toContain('application/jose');
      expect(open(res)).toMatchObject({ statusCode: 401, errorCode: 'invalid_signature', requestId: 'req-enc-401-01' });
    });

    it('binds the response key: swapping it breaks the signature', async () => {
      const token = await adminLogin();
      const { headers } = signRequest({ method: 'GET', target: '/api/v1/auth/me', requestId: 'req-swapkey-001', responseKey: client.header, kid: KID, secret: SECRET });
      const attacker = newClientKey();
      const res = await t
        .http()
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${token}`)
        .set('X-Request-Id', 'req-swapkey-001')
        .set('X-Response-Key', attacker.header)
        .set(headers)
        .buffer(true)
        .parse(asText);
      expect(res.status).toBe(401);
      const plaintext = decryptCompact(res.body as string, attacker.privateKey).plaintext;
      expect(JSON.parse(plaintext)).toMatchObject({ errorCode: 'invalid_signature' });
    });
  });

  describe('request audit log', () => {
    it('never stores the signature, but keeps the other signature headers', async () => {
      const token = await adminLogin();
      const requestId = randomUUID();
      await signed({ method: 'get', path: '/api/v1/auth/me', token, requestId }).expect(200);
      const entry = await waitFor(async () => {
        await flushAuditLogs(t);
        const res = await signed({ method: 'get', path: `/api/v1/audit-logs?requestId=${requestId}`, token }).expect(200);
        return res.body.items[0] as { headers: Record<string, string> } | undefined;
      });
      expect(entry.headers).not.toHaveProperty('x-signature');
      expect(entry.headers['x-signature-key-id']).toBe(KID);
      expect(entry.headers['x-signature-nonce']).toEqual(expect.any(String));
    });
  });

  describe('OpenAPI', () => {
    it('documents the four optional headers on every /api/v1 operation', async () => {
      const res = await t.http().get('/docs/openapi.json').expect(200);
      const document = res.body as {
        info: { description: string };
        paths: Record<string, Record<string, { parameters?: { $ref?: string }[] }>>;
        components: { parameters: Record<string, { name: string; in: string; required: boolean }> };
      };
      expect(document.info.description).toContain('Request signing');
      const ids = { SignatureKeyId: 'X-Signature-Key-Id', SignatureTimestamp: 'X-Signature-Timestamp', SignatureNonce: 'X-Signature-Nonce', Signature: 'X-Signature' };
      for (const [id, name] of Object.entries(ids)) {
        expect(document.components.parameters[id]).toMatchObject({ name, in: 'header', required: false });
      }
      for (const [path, operations] of Object.entries(document.paths)) {
        for (const [method, operation] of Object.entries(operations)) {
          for (const id of Object.keys(ids)) {
            const documented = operation.parameters?.some((p) => p.$ref === `#/components/parameters/${id}`) ?? false;
            expect(documented, `${id} on ${method.toUpperCase()} ${path}`).toBe(path.startsWith('/api/v1/'));
          }
        }
      }
    });
  });
});
