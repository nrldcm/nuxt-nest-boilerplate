import { createSign, generateKeyPairSync } from 'node:crypto';
import { afterEach, vi } from 'vitest';
import { env, resetEnvCache } from '../../dist/config/env.js';
import { bearer, createTestApp, createUser, uniqueEmail, type TestApp } from '../app.js';
import { adminToken, userWithRole } from './helpers.js';
import { stepUpHeaders } from './identity-helpers.js';

const REDIRECT = 'http://localhost:5173/auth/callback';
const GOOGLE_CLIENT = 'e2e-google-client';
const KID = 'e2e-kid';

const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

function idToken(claims: Record<string, unknown>): string {
  const head = b64({ alg: 'RS256', typ: 'JWT', kid: KID });
  const body = b64({
    iss: 'https://accounts.google.com',
    aud: GOOGLE_CLIENT,
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 600,
    email_verified: true,
    ...claims,
  });
  return `${head}.${body}.${createSign('RSA-SHA256').update(`${head}.${body}`).sign(privateKey).toString('base64url')}`;
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('social login', () => {
  let t: TestApp;
  let admin: string;
  let profile: { sub: string; email: string; email_verified?: boolean };
  let nonceOverride: string | undefined;
  const realFetch = globalThis.fetch;

  beforeAll(async () => {
    process.env.GOOGLE_CLIENT_ID = GOOGLE_CLIENT;
    process.env.GOOGLE_CLIENT_SECRET = 'e2e-google-secret';
    process.env.FACEBOOK_APP_ID = 'e2e-fb-app';
    process.env.FACEBOOK_APP_SECRET = 'e2e-fb-secret';
    process.env.OAUTH_REDIRECT_URIS = REDIRECT;
    resetEnvCache();
    expect(env().GOOGLE_CLIENT_ID).toBe(GOOGLE_CLIENT);
    t = await createTestApp();
    admin = await adminToken(t);
  });
  afterAll(async () => {
    await t.close();
    delete process.env.GOOGLE_CLIENT_ID;
    delete process.env.GOOGLE_CLIENT_SECRET;
    delete process.env.FACEBOOK_APP_ID;
    delete process.env.FACEBOOK_APP_SECRET;
    delete process.env.OAUTH_REDIRECT_URIS;
    resetEnvCache();
  });

  let lastNonce = '';
  beforeEach(() => {
    nonceOverride = undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input instanceof Request ? input.url : input);
        if (url.includes('googleapis.com/oauth2/v3/certs')) return json({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: KID, alg: 'RS256', use: 'sig' }] });
        if (url.includes('oauth2.googleapis.com/token')) {
          return json({ id_token: idToken({ ...profile, given_name: 'Goo', family_name: 'Gle', nonce: nonceOverride ?? lastNonce }) });
        }
        if (url.includes('graph.facebook.com') && url.includes('/oauth/access_token')) return json({ access_token: 'fb-access' });
        if (url.includes('graph.facebook.com') && url.includes('/me')) {
          return json({ id: profile.sub, email: profile.email, first_name: 'Fa', last_name: 'Ce' });
        }
        return realFetch(input as string, init);
      }),
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  async function start(provider: 'google' | 'facebook', headers: Record<string, string> = {}, intent: 'login' | 'link' = 'login') {
    const res = await t.http().post(`/api/v1/auth/oauth/${provider}/start`).set(headers).send({ redirectUri: REDIRECT, intent });
    if (res.status === 200) {
      const url = new URL(res.body.authorizationUrl as string);
      lastNonce = url.searchParams.get('nonce') ?? '';
      return { res, state: url.searchParams.get('state')!, url };
    }
    return { res, state: '', url: null };
  }
  const callback = (provider: string, state: string, code = 'auth-code') =>
    t.http().post(`/api/v1/auth/oauth/${provider}/callback`).set('X-Device-Id', 'e2e-device-1234567890').send({ code, state });

  it('lists the configured providers', async () => {
    const res = await t.http().get('/api/v1/auth/oauth/providers').expect(200);
    expect(res.body.providers.sort()).toEqual(['facebook', 'google']);
  });

  it('starts with PKCE S256, a state and a nonce, and only for allow-listed redirect URIs', async () => {
    const { url } = await start('google');
    expect(url!.origin).toBe('https://accounts.google.com');
    expect(url!.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url!.searchParams.get('code_challenge')).toBeTruthy();
    expect(url!.searchParams.get('nonce')).toBeTruthy();
    expect(url!.searchParams.get('state')).toHaveLength(43);
    await t.http().post('/api/v1/auth/oauth/google/start').send({ redirectUri: 'https://evil.example.com/cb', intent: 'login' }).expect(400);
    await t.http().post('/api/v1/auth/oauth/github/start').send({ redirectUri: REDIRECT }).expect(400);
  });

  it('creates a pending sign-up for an unknown identity, never a session', async () => {
    const email = uniqueEmail('google');
    profile = { sub: `g-${email}`, email };
    const { state } = await start('google');
    const res = await callback('google', state).expect(202);
    expect(res.body.errorCode).toBe('pending_approval');
    expect(res.body.accessToken).toBeUndefined();

    const page = await t.http().get('/api/v1/users').query({ status: 'pending', search: email }).set(bearer(admin)).expect(200);
    expect(page.body.items[0]).toMatchObject({ email, status: 'pending', roles: [] });

    const again = await start('google');
    await callback('google', again.state).expect(202);
  });

  it('rejects a replayed state and a state used with another provider', async () => {
    profile = { sub: `g-${uniqueEmail()}`, email: uniqueEmail('replay') };
    const { state } = await start('google');
    await callback('google', state).expect(202);
    const replay = await callback('google', state).expect(400);
    expect(replay.body.errorCode).toBe('invalid_token');

    const other = await start('google');
    const wrong = await callback('facebook', other.state).expect(400);
    expect(wrong.body.errorCode).toBe('invalid_token');
  });

  it('rejects an id_token whose nonce does not match', async () => {
    profile = { sub: `g-${uniqueEmail()}`, email: uniqueEmail('nonce') };
    const { state } = await start('google');
    nonceOverride = 'not-the-nonce';
    await callback('google', state).expect(401);
  });

  it('never links automatically: a verified email of an existing user answers link_required', async () => {
    const user = await createUser(t, admin);
    profile = { sub: `g-${user.email}`, email: user.email };
    const { state } = await start('google');
    const res = await callback('google', state).expect(409);
    expect(res.body.errorCode).toBe('link_required');
    const identities = await t.http().get('/api/v1/auth/identities').set(bearer((await userLogin(user)).accessToken)).expect(200);
    expect(identities.body).toEqual([]);
  });

  it('does not reveal or touch an existing account when the provider email is unverified', async () => {
    const user = await createUser(t, admin);
    profile = { sub: `g-unverified-${user.email}`, email: user.email, email_verified: false };
    const { state } = await start('google');
    const res = await callback('google', state).expect(202);
    expect(res.body.errorCode).toBe('pending_approval');
  });

  async function userLogin(user: { email: string; password: string }) {
    const res = await t.http().post('/api/v1/auth/login').send({ email: user.email, password: user.password }).expect(200);
    return res.body as { accessToken: string };
  }

  it('links from a signed-in profile with a step-up, then signs in through the identity and lists and unlinks it', async () => {
    const user = await userWithRole(t, admin, 'user');
    const headers = { ...bearer(user.token), ...(await stepUpHeaders(t, user.token)) };
    const sub = `g-link-${user.id}`;
    profile = { sub, email: `${sub}@gmail.example.com` };

    const linkStart = await start('google', headers, 'link');
    expect(linkStart.res.status).toBe(200);
    const linked = await callback('google', linkStart.state).expect(200);
    expect(linked.body).toMatchObject({ linked: true, identity: { provider: 'google' } });

    const list = await t.http().get('/api/v1/auth/identities').set(bearer(user.token)).expect(200);
    expect(list.body).toHaveLength(1);

    const login = await start('google');
    const signedIn = await callback('google', login.state);
    expect(signedIn.status).toBe(200);
    expect(signedIn.body.accessToken ?? signedIn.body.mfaToken).toBeTruthy();

    await t
      .http()
      .delete(`/api/v1/auth/identities/${list.body[0].id}`)
      .set({ ...bearer(user.token), ...(await stepUpHeaders(t, user.token)) })
      .expect(204);
    await t.http().get('/api/v1/auth/identities').set(bearer(user.token)).expect(200, []);
  });

  it('needs authentication for the link intent and refuses to link an account owned by someone else', async () => {
    await start('google', {}, 'link').then(({ res }) => expect(res.status).toBe(401));
    const owner = await userWithRole(t, admin, 'user');
    const other = await userWithRole(t, admin, 'user');
    const sub = `g-shared-${owner.id}`;
    profile = { sub, email: `${sub}@gmail.example.com` };
    for (const [who, expected] of [[owner, 200], [other, 409]] as const) {
      const headers = { ...bearer(who.token), ...(await stepUpHeaders(t, who.token)) };
      const { state } = await start('google', headers, 'link');
      await callback('google', state).expect(expected);
    }
  });

  it('signs in with Facebook through Graph', async () => {
    const email = uniqueEmail('fb');
    profile = { sub: `fb-${email}`, email };
    const { state } = await start('facebook');
    await callback('facebook', state).expect(202);
    const page = await t.http().get('/api/v1/users').query({ status: 'pending', search: email }).set(bearer(admin)).expect(200);
    expect(page.body.items).toHaveLength(1);
  });
});
