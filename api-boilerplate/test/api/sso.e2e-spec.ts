import { createHash, createPublicKey, generateKeyPairSync, randomBytes } from 'node:crypto';
import { JwtVerifier } from '@nestjs/authentication';
import { env, resetEnvCache } from '../../dist/config/env.js';
import { bearer, createTestApp, type TestApp } from '../app.js';
import { adminToken, userWithRole } from './helpers.js';
import { stepUpHeaders } from './identity-helpers.js';

const ISSUER = 'https://secure.example.test';
const APP_CALLBACK = 'https://app1.example.test/callback';
const APP_LOGOUT = 'https://app1.example.test/signed-out';
const SPA_CALLBACK = 'http://127.0.0.1:4100/callback';

interface Client {
  id: string;
  clientId: string;
  secret: string | null;
}

const pkce = () => {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
};

function signingKey(kid: string): string {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  return `${kid}:${privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64url')}`;
}

describe('single sign-on (OpenID Connect provider)', () => {
  let t: TestApp;
  let admin: string;
  let confidential: Client;
  let spa: Client;
  let narrow: Client;

  const register = async (body: Record<string, unknown>): Promise<Client> => {
    const res = await t
      .http()
      .post('/api/v1/sso/clients')
      .set({ ...bearer(admin), ...(await stepUpHeaders(t, admin)) })
      .send(body)
      .expect(201);
    return { id: res.body.client.id, clientId: res.body.client.clientId, secret: res.body.clientSecret };
  };

  /** What the BFF does once the user is signed in: returns the code the browser would carry back to the app. */
  const authorize = async (client: Client, overrides: Record<string, unknown> = {}, token = admin) => {
    const { verifier, challenge } = pkce();
    const request = {
      clientId: client.clientId,
      redirectUri: client === spa ? SPA_CALLBACK : APP_CALLBACK,
      responseType: 'code',
      scope: 'openid profile email offline_access api',
      state: 'state-123',
      nonce: 'nonce-456',
      codeChallenge: challenge,
      codeChallengeMethod: 'S256',
      ...overrides,
    };
    const res = await t.http().post('/api/v1/sso/authorize').set(bearer(token)).send(request);
    const redirect = res.status === 200 ? new URL(res.body.redirectTo as string) : null;
    return { res, redirect, code: redirect?.searchParams.get('code') ?? '', verifier, request };
  };

  const token = (body: Record<string, unknown>) => t.http().post('/api/v1/sso/token').send(body);

  const exchange = (client: Client, code: string, verifier: string, redirectUri = APP_CALLBACK) =>
    token({ grantType: 'authorization_code', clientId: client.clientId, clientSecret: client.secret ?? undefined, code, codeVerifier: verifier, redirectUri });

  const signIn = async (client: Client = confidential, overrides: Record<string, unknown> = {}) => {
    const { code, verifier, request } = await authorize(client, overrides);
    const res = await exchange(client, code, verifier, request.redirectUri as string);
    expect(res.status).toBe(200);
    return res.body as { access_token: string; refresh_token?: string; id_token?: string; scope: string; expires_in: number };
  };

  beforeAll(async () => {
    process.env.SSO_ISSUER = ISSUER;
    process.env.SSO_SIGNING_KEYS = `${signingKey('e2e-current')},${signingKey('e2e-previous')}`;
    resetEnvCache();
    expect(env().SSO_SIGNING_KEYS).toHaveLength(2);
    t = await createTestApp();
    admin = await adminToken(t);
    confidential = await register({
      name: 'App One',
      type: 'confidential',
      redirectUris: [APP_CALLBACK],
      postLogoutRedirectUris: [APP_LOGOUT],
      allowedScopes: ['openid', 'profile', 'email', 'roles', 'offline_access', 'api'],
    });
    spa = await register({
      name: 'Single-page app',
      type: 'public',
      redirectUris: [SPA_CALLBACK],
      allowedScopes: ['openid', 'profile', 'email', 'offline_access', 'api'],
    });
    narrow = await register({ name: 'Identity only', type: 'confidential', redirectUris: [APP_CALLBACK], allowedScopes: ['openid', 'email'] });
  });

  afterAll(async () => {
    await t.close();
    delete process.env.SSO_ISSUER;
    delete process.env.SSO_SIGNING_KEYS;
    resetEnvCache();
  });

  describe('discovery', () => {
    it('publishes the provider metadata for the issuer', async () => {
      const res = await t.http().get('/api/v1/sso/metadata').expect(200);
      expect(res.body).toMatchObject({
        issuer: ISSUER,
        authorization_endpoint: `${ISSUER}/oauth2/authorize`,
        token_endpoint: `${ISSUER}/oauth2/token`,
        jwks_uri: `${ISSUER}/oauth2/jwks`,
        code_challenge_methods_supported: ['S256'],
        id_token_signing_alg_values_supported: ['ES256'],
        authorization_response_iss_parameter_supported: true,
      });
    });

    it('publishes every signing key, public parts only', async () => {
      const res = await t.http().get('/api/v1/sso/jwks').expect(200);
      expect(res.body.keys.map((k: { kid: string }) => k.kid)).toEqual(['e2e-current', 'e2e-previous']);
      expect(JSON.stringify(res.body)).not.toContain('"d"');
    });
  });

  describe('client registration', () => {
    it('shows a secret only once, and never stores or returns it again', async () => {
      expect(confidential.secret).toMatch(/^sso_/);
      expect(spa.secret).toBeNull();
      const res = await t.http().get(`/api/v1/sso/clients/${confidential.id}`).set(bearer(admin)).expect(200);
      expect(JSON.stringify(res.body)).not.toContain(confidential.secret!);
      expect(res.body).not.toHaveProperty('secretHash');
    });

    it.each([
      ['an http redirect off loopback', { redirectUris: ['http://app.example.test/cb'] }],
      ['a fragment', { redirectUris: ['https://app.example.test/cb#x'] }],
      ['a wildcard', { redirectUris: ['https://*.example.test/cb'] }],
      ['a custom scheme on a confidential client', { redirectUris: ['com.example.app:/cb'] }],
    ])('refuses %s', async (_, body) => {
      await t
        .http()
        .post('/api/v1/sso/clients')
        .set({ ...bearer(admin), ...(await stepUpHeaders(t, admin)) })
        .send({ name: 'Bad', type: 'confidential', ...body })
        .expect(400);
    });

    it('is closed to users without the sso-clients permissions', async () => {
      const user = await userWithRole(t, admin, 'user');
      await t.http().get('/api/v1/sso/clients').set(bearer(user.token)).expect(403);
      await t.http().post('/api/v1/sso/clients').set(bearer(user.token)).send({ name: 'x', type: 'public', redirectUris: [SPA_CALLBACK] }).expect(403);
    });
  });

  describe('authorization request checks', () => {
    const check = (overrides: Record<string, unknown>) =>
      t
        .http()
        .post('/api/v1/sso/authorize/check')
        .send({
          clientId: confidential.clientId,
          redirectUri: APP_CALLBACK,
          responseType: 'code',
          scope: 'openid',
          codeChallenge: pkce().challenge,
          codeChallengeMethod: 'S256',
          ...overrides,
        });

    it('accepts a valid request and names the app', async () => {
      const res = await check({}).expect(200);
      expect(res.body).toEqual({ clientName: 'App One', scope: 'openid' });
    });

    it.each([
      ['an unknown client', { clientId: 'nope' }, 'invalid_request'],
      ['an unregistered redirect_uri', { redirectUri: 'https://evil.example.test/callback' }, 'invalid_redirect_uri'],
      ['a redirect_uri that only shares a prefix', { redirectUri: `${APP_CALLBACK}/../x` }, 'invalid_redirect_uri'],
    ])('never redirects for %s', async (_, overrides, error) => {
      const res = await check(overrides).expect(400);
      expect(res.body).toMatchObject({ errorCode: error, redirect: false });
    });

    it.each([
      ['the implicit flow', { responseType: 'token' }, 'unsupported_response_type'],
      ['a plain PKCE challenge', { codeChallengeMethod: 'plain' }, 'invalid_request'],
      ['no PKCE', { codeChallenge: undefined, codeChallengeMethod: undefined }, 'invalid_request'],
      ['no openid scope', { scope: 'profile' }, 'invalid_scope'],
      ['a scope the app is not allowed', { clientId: undefined, scope: 'openid api' }, 'invalid_scope'],
      ['prompt=none with another value', { prompt: 'none login' }, 'invalid_request'],
    ])('returns a redirectable error for %s', async (_, overrides, error) => {
      const body = 'clientId' in overrides ? { ...overrides, clientId: narrow.clientId } : overrides;
      const res = await check(body).expect(400);
      expect(res.body).toMatchObject({ errorCode: error, redirect: true });
    });
  });

  describe('authorization code flow', () => {
    it('sends the code back with state and iss, and exchanges it for verifiable tokens', async () => {
      const { redirect, code, verifier } = await authorize(confidential);
      expect(`${redirect!.origin}${redirect!.pathname}`).toBe(APP_CALLBACK);
      expect(redirect!.searchParams.get('state')).toBe('state-123');
      expect(redirect!.searchParams.get('iss')).toBe(ISSUER);

      const res = await exchange(confidential, code, verifier).expect(200);
      expect(res.body).toMatchObject({ token_type: 'Bearer', scope: 'openid profile email offline_access api' });
      expect(res.body.refresh_token).toEqual(expect.any(String));

      const jwks = (await t.http().get('/api/v1/sso/jwks')).body.keys as Record<string, string>[];
      const key = createPublicKey({ key: jwks[0]!, format: 'jwk' });
      const claims = await new JwtVerifier({ key, algorithms: ['ES256'], issuer: ISSUER, audience: confidential.clientId }).verify(res.body.id_token);
      expect(claims).toMatchObject({ nonce: 'nonce-456', email: 'admin@example.com', email_verified: true, azp: confidential.clientId });
      expect(claims.sid).toEqual(expect.any(String));
      expect(claims.auth_time).toEqual(expect.any(Number));
      expect(claims.at_hash).toBe(createHash('sha256').update(res.body.access_token).digest().subarray(0, 16).toString('base64url'));
    });

    it('lets a public client exchange with PKCE alone', async () => {
      const body = await signIn(spa);
      expect(body.access_token).toEqual(expect.any(String));
    });

    it('releases only what the scopes allow, and no refresh token without offline_access', async () => {
      const body = await signIn(narrow, { scope: 'openid email' });
      expect(body.refresh_token).toBeUndefined();
      const info = await t.http().post('/api/v1/sso/userinfo').send({ accessToken: body.access_token }).expect(200);
      expect(info.body).toEqual({ sub: expect.any(String), email: 'admin@example.com', email_verified: true });
    });

    it.each([
      ['a wrong code_verifier', (v: string) => ({ codeVerifier: `${v.slice(0, -1)}${v.endsWith('A') ? 'B' : 'A'}` }), 'invalid_grant'],
      ['a different redirect_uri', () => ({ redirectUri: 'https://app1.example.test/other' }), 'invalid_grant'],
      ['a wrong client secret', () => ({ clientSecret: 'sso_wrong' }), 'invalid_client'],
      ['no client secret', () => ({ clientSecret: undefined }), 'invalid_client'],
    ])('refuses %s', async (_, change, error) => {
      const { code, verifier } = await authorize(confidential);
      const res = await token({
        grantType: 'authorization_code',
        clientId: confidential.clientId,
        clientSecret: confidential.secret,
        code,
        codeVerifier: verifier,
        redirectUri: APP_CALLBACK,
        ...change(verifier),
      });
      expect(res.body.errorCode).toBe(error);
    });

    it('refuses a public client that sends a secret, and another client using the code', async () => {
      const { code, verifier } = await authorize(spa);
      expect((await token({ grantType: 'authorization_code', clientId: spa.clientId, clientSecret: 'x', code, codeVerifier: verifier, redirectUri: SPA_CALLBACK })).body.errorCode).toBe('invalid_client');
      const stolen = await authorize(confidential);
      expect((await exchange(narrow, stolen.code, stolen.verifier)).body.errorCode).toBe('invalid_grant');
    });

    it('spends a code once, and a replay ends the session it produced', async () => {
      const { code, verifier } = await authorize(confidential);
      const first = await exchange(confidential, code, verifier).expect(200);
      await t.http().post('/api/v1/sso/userinfo').send({ accessToken: first.body.access_token }).expect(200);

      const replay = await exchange(confidential, code, verifier);
      expect(replay.body.errorCode).toBe('invalid_grant');
      const after = await t.http().post('/api/v1/sso/userinfo').send({ accessToken: first.body.access_token });
      expect(after.body.errorCode).toBe('invalid_token');
    });

    it('refuses an unsupported grant', async () => {
      const res = await token({ grantType: 'password', clientId: confidential.clientId, clientSecret: confidential.secret });
      expect(res.body.errorCode).toBe('unsupported_grant_type');
    });
  });

  describe('tokens', () => {
    it('work on the API only with the api scope', async () => {
      const withApi = await signIn(confidential);
      await t.http().get('/api/v1/auth/me').set(bearer(withApi.access_token)).expect(200);
      const identityOnly = await signIn(narrow, { scope: 'openid email' });
      await t.http().get('/api/v1/auth/me').set(bearer(identityOnly.access_token)).expect(401);
    });

    it('cannot be used to authorize another app', async () => {
      const appToken = (await signIn(confidential)).access_token;
      const { res } = await authorize(spa, {}, appToken);
      expect(res.status).toBe(403);
      expect(res.body.errorCode).toBe('access_denied');
    });

    it('rotate on refresh, only for the client they were issued to', async () => {
      const first = await signIn(confidential);
      const stolen = await token({ grantType: 'refresh_token', clientId: narrow.clientId, clientSecret: narrow.secret, refreshToken: first.refresh_token });
      expect(stolen.body.errorCode).toBe('invalid_grant');

      const refreshed = await token({ grantType: 'refresh_token', clientId: confidential.clientId, clientSecret: confidential.secret, refreshToken: first.refresh_token }).expect(200);
      expect(refreshed.body.refresh_token).not.toBe(first.refresh_token);
      expect(refreshed.body.scope).toBe(first.scope);
      await t.http().get('/api/v1/auth/me').set(bearer(refreshed.body.access_token)).expect(200);
    });

    it('stop working once revoked', async () => {
      const issued = await signIn(confidential);
      await t.http().post('/api/v1/sso/revoke').send({ token: issued.refresh_token, clientId: confidential.clientId, clientSecret: confidential.secret }).expect(204);
      const res = await token({ grantType: 'refresh_token', clientId: confidential.clientId, clientSecret: confidential.secret, refreshToken: issued.refresh_token });
      expect(res.body.errorCode).toBe('invalid_grant');
    });

    it('stop working at once when the app loses a scope or is disabled, access tokens included', async () => {
      const app = await register({ name: 'Shrinking', type: 'public', redirectUris: [SPA_CALLBACK], allowedScopes: ['openid', 'offline_access', 'api'] });
      const client = { ...app, secret: null };
      const signedIn = async (scope: string) => {
        const { code, verifier } = await authorize(client, { scope, redirectUri: SPA_CALLBACK });
        return (await exchange(client, code, verifier, SPA_CALLBACK).expect(200)).body;
      };
      const first = await signedIn('openid offline_access api');
      await t.http().get('/api/v1/auth/me').set(bearer(first.access_token)).expect(200);
      await t.http().patch(`/api/v1/sso/clients/${app.id}`).set(bearer(admin)).send({ allowedScopes: ['openid', 'offline_access'] }).expect(200);
      await t.http().get('/api/v1/auth/me').set(bearer(first.access_token)).expect(401);
      expect((await token({ grantType: 'refresh_token', clientId: app.clientId, refreshToken: first.refresh_token })).body.errorCode).toBe('invalid_grant');
    });

    it('stop working when the app is disabled', async () => {
      const app = await register({ name: 'Disposable', type: 'public', redirectUris: [SPA_CALLBACK], allowedScopes: ['openid', 'offline_access'] });
      const { code, verifier } = await authorize({ ...app, secret: null }, { scope: 'openid offline_access', redirectUri: SPA_CALLBACK });
      const issued = (await exchange({ ...app, secret: null }, code, verifier, SPA_CALLBACK).expect(200)).body;
      await t.http().patch(`/api/v1/sso/clients/${app.id}`).set(bearer(admin)).send({ enabled: false }).expect(200);
      const res = await token({ grantType: 'refresh_token', clientId: app.clientId, refreshToken: issued.refresh_token });
      expect(res.body.errorCode).toBe('invalid_client');
    });
  });

  describe('sessions of apps', () => {
    const sidOf = (idToken: string) => JSON.parse(Buffer.from(idToken.split('.')[1]!, 'base64url').toString()).sid as string;
    const listed = async (sid: string) => {
      const res = await t.http().get('/api/v1/auth/sessions?include=ended').set(bearer(admin)).expect(200);
      return (res.body.items as { id: string; app: { clientId: string; name: string; serverSide: boolean; removed: boolean } | null }[]).find((item) => item.id === sid);
    };

    it('says which app a session was issued to, and keeps it when the app refreshes', async () => {
      const issued = await signIn(confidential);
      const sid = sidOf(issued.id_token!);
      expect((await listed(sid))!.app).toEqual({ clientId: confidential.clientId, name: 'App One', serverSide: true, removed: false });

      await token({ grantType: 'refresh_token', clientId: confidential.clientId, clientSecret: confidential.secret, refreshToken: issued.refresh_token }).expect(200);
      expect((await listed(sid))!.app).toMatchObject({ clientId: confidential.clientId, name: 'App One' });

      const publicApp = await signIn(spa);
      expect((await listed(sidOf(publicApp.id_token!)))!.app).toMatchObject({ clientId: spa.clientId, serverSide: false });
    });

    it('shows no app for an ordinary sign-in, and the same app to an administrator', async () => {
      const me = (await t.http().get('/api/v1/auth/me').set(bearer(admin)).expect(200)).body;
      const own = (await t.http().get('/api/v1/auth/sessions').set(bearer(admin)).expect(200)).body.items as { current: boolean; app: unknown }[];
      expect(own.find((item) => item.current)!.app).toBeNull();

      const issued = await signIn(confidential);
      const seen = (await t.http().get(`/api/v1/users/${me.id}/sessions`).set(bearer(admin)).expect(200)).body.items as { id: string; app: { name: string } | null }[];
      expect(seen.find((item) => item.id === sidOf(issued.id_token!))!.app).toMatchObject({ name: 'App One' });
    });

    it('uses the current name of the app, and says so when the app was removed', async () => {
      const app = await register({ name: 'Short lived', type: 'public', redirectUris: [SPA_CALLBACK], allowedScopes: ['openid'] });
      const client = { ...app, secret: null };
      const { code, verifier } = await authorize(client, { scope: 'openid', redirectUri: SPA_CALLBACK });
      const issued = (await exchange(client, code, verifier, SPA_CALLBACK).expect(200)).body;
      const sid = sidOf(issued.id_token);

      await t.http().patch(`/api/v1/sso/clients/${app.id}`).set(bearer(admin)).send({ name: 'Renamed app' }).expect(200);
      expect((await listed(sid))!.app).toMatchObject({ name: 'Renamed app', removed: false });

      await t
        .http()
        .delete(`/api/v1/sso/clients/${app.id}`)
        .set({ ...bearer(admin), ...(await stepUpHeaders(t, admin)) })
        .expect(204);
      expect((await listed(sid))!.app).toEqual({ clientId: app.clientId, name: 'An app that was removed', serverSide: true, removed: true });
    });
  });

  describe('logout', () => {
    it('ends the app session and redirects only to a registered post-logout URI', async () => {
      const issued = await signIn(confidential);
      const res = await t
        .http()
        .post('/api/v1/sso/end-session')
        .send({ idTokenHint: issued.id_token, postLogoutRedirectUri: APP_LOGOUT, state: 'bye' })
        .expect(200);
      expect(res.body.redirectTo).toBe(`${APP_LOGOUT}?state=bye`);
      const after = await t.http().post('/api/v1/sso/userinfo').send({ accessToken: issued.access_token });
      expect(after.body.errorCode).toBe('invalid_token');

      const elsewhere = await t
        .http()
        .post('/api/v1/sso/end-session')
        .send({ idTokenHint: issued.id_token, postLogoutRedirectUri: 'https://evil.example.test/' })
        .expect(200);
      expect(elsewhere.body.redirectTo).toBeNull();
    });
  });
});
