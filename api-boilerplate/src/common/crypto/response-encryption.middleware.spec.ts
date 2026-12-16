import { generateKeyPairSync, type KeyObject } from 'node:crypto';
import { createServer, type RequestListener, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import express, { type Express } from 'express';
import { decryptCompact, toBase64Url } from './jwe.js';
import { responseEncryptionMiddleware, type ResponseEncryptionMode } from './response-encryption.middleware.js';

function clientKey(kid = 'client-key-0001'): { privateKey: KeyObject; header: string } {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const { x, y } = publicKey.export({ format: 'jwk' });
  return { privateKey, header: toBase64Url(JSON.stringify({ kty: 'EC', crv: 'P-256', x, y, kid })) };
}

function buildApp(mode: ResponseEncryptionMode): Express {
  const app = express();
  app.use((req, res, next) => {
    res.setHeader('X-Request-Id', req.header('x-request-id') ?? 'generated-id-1');
    next();
  });
  app.use(responseEncryptionMiddleware(mode));
  app.get('/api/v1/thing', (_req, res) => void res.json({ ok: true, name: 'thing' }));
  app.get('/api/v1/text', (_req, res) => void res.send('plain text'));
  app.get('/api/v1/empty', (_req, res) => void res.status(204).end());
  app.get('/api/v1/none', (_req, res) => void res.status(200).send());
  app.get('/api/v1/boom', (_req, res) => void res.status(409).json({ statusCode: 409, message: 'conflict' }));
  app.get('/api/v1/written', (_req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.write('{"a":');
    res.end('1}');
  });
  app.get('/api/v1/ended', (_req, res) => void res.end('{"b":2}'));
  app.get('/api/v1/stream', (_req, res) => {
    res.setHeader('Content-Type', 'application/json');
    Readable.from(['{"s":', '3}']).pipe(res);
  });
  app.get('/api/v1/file', (_req, res) => void res.sendFile(fileURLToPath(import.meta.url)));
  app.get('/api/v1/huge', (_req, res) => void res.end(Buffer.alloc(17 * 1024 * 1024, 'x')));
  app.get('/api/health', (_req, res) => void res.json({ status: 'ok' }));
  app.get('/api/metrics', (_req, res) => void res.type('text/plain').send('# metrics'));
  app.get('/docs/openapi.json', (_req, res) => void res.json({ openapi: '3' }));
  app.get('/other', (_req, res) => void res.json({ other: true }));
  app.options('/api/v1/thing', (_req, res) => void res.status(204).end());
  return app;
}

describe('responseEncryptionMiddleware', () => {
  let server: Server;
  let base: string;
  let mode: ResponseEncryptionMode;
  const handler: RequestListener = (req, res) => buildApp(mode)(req, res);

  beforeAll(async () => {
    server = createServer(handler);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));
  beforeEach(() => {
    mode = 'optional';
  });

  const call = (path: string, init: { key?: string; method?: string; id?: string } = {}) =>
    fetch(base + path, {
      method: init.method ?? 'GET',
      headers: {
        ...(init.key === undefined ? {} : { 'X-Response-Key': init.key }),
        ...(init.id === undefined ? {} : { 'X-Request-Id': init.id }),
      },
    });

  it('leaves responses plain without a key in optional mode, and still varies on it', async () => {
    const res = await call('/api/v1/thing');
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(res.headers.get('vary')).toContain('X-Response-Key');
    expect(await res.json()).toEqual({ ok: true, name: 'thing' });
  });

  it('encrypts JSON bodies with correct framing and binds them to the request id', async () => {
    const { privateKey, header } = clientKey();
    const res = await call('/api/v1/thing', { key: header, id: 'req-abcdef12' });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/jose; charset=utf-8');
    expect(res.headers.get('vary')).toContain('X-Response-Key');
    const body = await res.text();
    expect(Number(res.headers.get('content-length'))).toBe(Buffer.byteLength(body));
    const { plaintext, header: jwe } = decryptCompact(body, privateKey);
    expect(JSON.parse(plaintext)).toEqual({ ok: true, name: 'thing' });
    expect(jwe).toMatchObject({ kid: 'client-key-0001', cty: 'json', rid: 'req-abcdef12' });
    expect(res.headers.get('x-request-id')).toBe('req-abcdef12');
    expect(Math.abs((jwe.iat as number) - Date.now() / 1000)).toBeLessThan(5);
  });

  it('encrypts error bodies and keeps the status', async () => {
    const { privateKey, header } = clientKey();
    const res = await call('/api/v1/boom', { key: header });
    expect(res.status).toBe(409);
    expect(JSON.parse(decryptCompact(await res.text(), privateKey).plaintext)).toEqual({ statusCode: 409, message: 'conflict' });
  });

  it('uses a fresh ephemeral key per response', async () => {
    const { header } = clientKey();
    const [a, b] = await Promise.all([call('/api/v1/thing', { key: header }), call('/api/v1/thing', { key: header })]);
    const epk = async (res: Response) => JSON.parse(Buffer.from((await res.text()).split('.')[0]!, 'base64url').toString()).epk.x as string;
    expect(await epk(a)).not.toBe(await epk(b));
  });

  it('encrypts non-JSON bodies and records their media type', async () => {
    const { privateKey, header } = clientKey();
    const res = await call('/api/v1/text', { key: header });
    const { plaintext, header: jwe } = decryptCompact(await res.text(), privateKey);
    expect(plaintext).toBe('plain text');
    expect(jwe.cty).toBe('text/html');
  });

  it('sends empty bodies as they are', async () => {
    const { header } = clientKey();
    const noContent = await call('/api/v1/empty', { key: header });
    expect(noContent.status).toBe(204);
    expect(await noContent.text()).toBe('');
    const none = await call('/api/v1/none', { key: header });
    expect(none.status).toBe(200);
    expect(await none.text()).toBe('');
    const head = await call('/api/v1/thing', { key: header, method: 'HEAD' });
    expect(head.status).toBe(200);
    expect(await head.text()).toBe('');
  });

  it.each([
    ['not base64url', '***'],
    ['not JSON', toBase64Url('nope')],
    ['without kid', toBase64Url(JSON.stringify({ kty: 'EC', crv: 'P-256', x: 'A'.repeat(43), y: 'A'.repeat(43) }))],
    ['too long', 'A'.repeat(1025)],
    ['a private key', toBase64Url(JSON.stringify({ kty: 'EC', crv: 'P-256', x: 'A'.repeat(43), y: 'A'.repeat(43), d: 'A'.repeat(43), kid: 'client-key-0001' }))],
    ['off the curve', toBase64Url(JSON.stringify({ kty: 'EC', crv: 'P-256', x: 'A'.repeat(43), y: 'A'.repeat(43), kid: 'client-key-0001' }))],
  ])('answers an invalid key (%s) with a plain 400', async (_name, key) => {
    const res = await call('/api/v1/thing', { key, id: 'req-abcdef12' });
    expect(res.status).toBe(400);
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(await res.json()).toMatchObject({
      statusCode: 400,
      error: 'Bad Request',
      errorCode: 'invalid_response_key',
      requestId: 'req-abcdef12',
      timestamp: expect.any(String),
    });
  });

  it('requires a key under /api/v1 in required mode only', async () => {
    mode = 'required';
    const missing = await call('/api/v1/thing', { id: 'req-abcdef12' });
    expect(missing.status).toBe(400);
    expect(await missing.json()).toMatchObject({ errorCode: 'response_key_required', requestId: 'req-abcdef12' });
    expect((await call('/other')).status).toBe(400);
    const { privateKey, header } = clientKey();
    const ok = await call('/api/v1/thing', { key: header });
    expect(JSON.parse(decryptCompact(await ok.text(), privateKey).plaintext)).toEqual({ ok: true, name: 'thing' });
    expect((await call('/api/v1/thing', { key: '***' })).status).toBe(400);
  });

  it.each(['/API/v1/thing', '/Api/V1/thing/', '/api/v1/thing/', '/%61pi/v1/thing', '/API/HEALTH-nope'])('requires a key for %s in required mode', async (path) => {
    mode = 'required';
    expect((await call(path)).status).toBe(400);
  });

  it('treats exempt paths case-insensitively', async () => {
    mode = 'required';
    const { header } = clientKey();
    expect((await call('/API/Health', { key: header })).status).toBe(200);
    expect((await call('/Docs/openapi.json')).status).toBe(200);
    expect(await (await call('/API/METRICS/')).text()).toBe('# metrics');
  });

  it('encrypts bodies written with res.write and res.end', async () => {
    const { privateKey, header } = clientKey();
    for (const [path, expected] of [['/api/v1/written', { a: 1 }], ['/api/v1/ended', { b: 2 }], ['/api/v1/stream', { s: 3 }]] as const) {
      const res = await call(path, { key: header });
      const body = await res.text();
      expect(res.headers.get('content-type'), path).toBe('application/jose; charset=utf-8');
      expect(body, path).not.toContain('"');
      expect(Number(res.headers.get('content-length'))).toBe(Buffer.byteLength(body));
      expect(JSON.parse(decryptCompact(body, privateKey).plaintext), path).toEqual(expected);
    }
  });

  it('encrypts files and drops their identifying headers', async () => {
    const { privateKey, header } = clientKey();
    const res = await call('/api/v1/file', { key: header });
    const body = await res.text();
    expect(res.headers.get('content-type')).toBe('application/jose; charset=utf-8');
    expect(res.headers.get('etag')).toBeNull();
    expect(res.headers.get('last-modified')).toBeNull();
    expect(body).not.toContain('responseEncryptionMiddleware');
    const { plaintext, header: jwe } = decryptCompact(body, privateKey);
    expect(plaintext).toContain('responseEncryptionMiddleware');
    expect(jwe.cty).not.toBe('json');
  });

  it('fails closed with a bodiless 500 when the body is too large', async () => {
    const { header } = clientKey();
    const res = await call('/api/v1/huge', { key: header });
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(text).not.toContain('xxxx');
    expect(JSON.parse(text)).toMatchObject({ statusCode: 500, message: 'Internal server error' });
  });

  it('ignores the header entirely when off', async () => {
    mode = 'off';
    const res = await call('/api/v1/thing', { key: '***' });
    expect(res.status).toBe(200);
    expect(res.headers.get('vary')).toBeNull();
    expect(await res.json()).toEqual({ ok: true, name: 'thing' });
  });

  it.each(['optional', 'required'] as const)('keeps health, metrics, docs and preflight plain in %s mode', async (value) => {
    mode = value;
    const { header } = clientKey();
    for (const path of ['/api/health', '/docs/openapi.json']) {
      const res = await call(path, { key: header });
      expect(res.headers.get('content-type')).toContain('application/json');
      expect(res.status).toBe(200);
    }
    expect(await (await call('/api/metrics', { key: header })).text()).toBe('# metrics');
    expect(await (await call('/api/health')).json()).toEqual({ status: 'ok' });
    expect((await call('/api/metrics', { key: '***' })).status).toBe(200);
    const preflight = await call('/api/v1/thing', { method: 'OPTIONS' });
    expect(preflight.status).toBe(204);
  });
});
