import { JwtSigner } from '@nestjs/authentication';
import express from 'express';
import request from 'supertest';
import { captureRawBody, parseSigningKeys, requestSigningMiddleware } from '../common/crypto/request-signing.js';
import { responseEncryptionMiddleware } from '../common/crypto/response-encryption.middleware.js';
import { ssoDirectAccess } from './sso-direct-access.js';

const config = {
  SSO_DIRECT_API_ACCESS: true,
  JWT_ACCESS_SECRET: 'direct-access-test-secret-0123456789abcdef',
  JWT_ISSUER: 'api',
  JWT_AUDIENCE: 'api',
};

const sign = (claims: Record<string, unknown>, overrides: Partial<{ key: string; type: string; issuer: string }> = {}) =>
  new JwtSigner({ key: overrides.key ?? config.JWT_ACCESS_SECRET, issuer: overrides.issuer ?? 'api', audience: 'api', type: overrides.type ?? 'at+jwt' }).sign({
    sub: 'u1',
    ...claims,
  });

const appToken = sign({ client_id: 'app1', scope: 'openid api' });

function build(direct: ReturnType<typeof ssoDirectAccess>) {
  const app = express();
  app.use(responseEncryptionMiddleware('required', direct));
  app.use(express.json({ verify: captureRawBody }));
  app.use(requestSigningMiddleware({ mode: 'required', keys: parseSigningKeys(`k1:${Buffer.alloc(32, 1).toString('base64url')}`), bypass: direct }));
  app.all(/.*/, (_req, res) => void res.json({ ok: true }));
  return app;
}

describe('ssoDirectAccess', () => {
  it('is absent while SSO_DIRECT_API_ACCESS is off, so the middlewares keep refusing', async () => {
    expect(ssoDirectAccess({ ...config, SSO_DIRECT_API_ACCESS: false })).toBeUndefined();
    const res = await request(build(undefined)).get('/api/v1/users').set('Authorization', `Bearer ${appToken}`);
    expect(res.status).toBe(400);
    expect(res.body.errorCode).toBe('response_key_required');
  });

  it('lets an app token with the api scope through unsigned and unencrypted', async () => {
    const res = await request(build(ssoDirectAccess(config))).get('/api/v1/users').set('Authorization', `Bearer ${appToken}`).expect(200);
    expect(res.body).toEqual({ ok: true });
  });

  it.each([
    ['no token', undefined],
    ['a token of this app (no client_id)', sign({})],
    ['an app token without the api scope', sign({ client_id: 'app1', scope: 'openid' })],
    ['a token signed with another key', sign({ client_id: 'app1', scope: 'api' }, { key: 'another-secret-another-secret-0123456789' })],
    ['a token of another issuer', sign({ client_id: 'app1', scope: 'api' }, { issuer: 'evil' })],
    ['a step-up token', sign({ client_id: 'app1', scope: 'api' }, { type: 'step-up+jwt' })],
  ])('refuses %s', async (_, token) => {
    const req = request(build(ssoDirectAccess(config))).get('/api/v1/users');
    if (token) void req.set('Authorization', `Bearer ${token}`);
    expect((await req).status).toBe(400);
  });

  it('still refuses a bad signature even with an app token, rather than skipping a check the caller asked for', async () => {
    const app = express();
    app.use(express.json({ verify: captureRawBody }));
    app.use(requestSigningMiddleware({ mode: 'required', keys: parseSigningKeys(`k1:${Buffer.alloc(32, 1).toString('base64url')}`), bypass: ssoDirectAccess(config) }));
    app.all(/.*/, (_req, res) => void res.json({ ok: true }));
    await request(app).get('/api/v1/users').set('Authorization', `Bearer ${appToken}`).set('X-Signature', 'forged').expect(401);
    await request(app).get('/api/v1/users').set('Authorization', `Bearer ${appToken}`).expect(200);
  });
});
