import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, vi } from 'vitest';
import { GoogleJwksCache } from './google-id-token.js';
import { appSecretProof, pkceChallenge } from './oauth-crypto.js';
import { jsonResponse, makeKey, signJwt } from './oauth-test-keys.js';
import { FacebookClient, GoogleClient, OAuthProviderError } from './oauth.providers.js';

const exchange = { code: 'auth-code', redirectUri: 'https://app.example.com/cb', codeVerifier: 'v'.repeat(43), nonce: 'n-1' };
const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe('GoogleClient', () => {
  const key = makeKey('g1');
  const client = () => new GoogleClient({ clientId: 'cid', clientSecret: 'csecret' }, new GoogleJwksCache());
  const idToken = (extra: Record<string, unknown> = {}) =>
    signJwt(key, {
      iss: 'https://accounts.google.com',
      aud: 'cid',
      sub: 'g-sub',
      email: 'a@example.com',
      email_verified: true,
      nonce: exchange.nonce,
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 600,
      ...extra,
    });

  it('builds an authorization URL with PKCE S256, state and nonce', () => {
    const url = new URL(client().authorizationUrl({ redirectUri: exchange.redirectUri, state: 's', nonce: 'n', codeChallenge: 'c' }));
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      client_id: 'cid',
      response_type: 'code',
      scope: 'openid email profile',
      state: 's',
      nonce: 'n',
      code_challenge: 'c',
      code_challenge_method: 'S256',
      redirect_uri: exchange.redirectUri,
    });
  });

  it('exchanges the code server-side with the verifier and verifies the id_token', async () => {
    fetchMock.mockImplementation(async (url: string | URL) =>
      String(url).includes('oauth2.googleapis.com') ? jsonResponse({ id_token: idToken() }) : jsonResponse({ keys: [key.jwk] }),
    );
    await expect(client().exchange(exchange)).resolves.toMatchObject({ subject: 'g-sub', email: 'a@example.com', emailVerified: true });
    const [, init] = fetchMock.mock.calls.find(([url]) => String(url).includes('oauth2.googleapis.com'))!;
    const sent = new URLSearchParams(String((init as RequestInit).body as URLSearchParams));
    expect(Object.fromEntries(sent)).toMatchObject({ code: 'auth-code', code_verifier: exchange.codeVerifier, client_secret: 'csecret' });
  });

  it('maps a bad id_token to a provider error', async () => {
    fetchMock.mockImplementation(async (url: string | URL) =>
      String(url).includes('oauth2.googleapis.com') ? jsonResponse({ id_token: idToken({ nonce: 'wrong' }) }) : jsonResponse({ keys: [key.jwk] }),
    );
    await expect(client().exchange(exchange)).rejects.toBeInstanceOf(OAuthProviderError);
  });

  it('fails when the token endpoint refuses the code', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ error: 'invalid_grant' }, { status: 400 }));
    await expect(client().exchange(exchange)).rejects.toBeInstanceOf(OAuthProviderError);
  });
});

describe('FacebookClient', () => {
  const client = new FacebookClient({ clientId: 'app-id', clientSecret: 'app-secret' });

  it('builds an authorization URL with PKCE and the email scope', () => {
    const url = new URL(client.authorizationUrl({ redirectUri: exchange.redirectUri, state: 's', nonce: 'n', codeChallenge: 'c' }));
    expect(url.hostname).toBe('www.facebook.com');
    expect(url.searchParams.get('scope')).toBe('email,public_profile');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('nonce')).toBeNull();
  });

  it('calls Graph /me with appsecret_proof', async () => {
    fetchMock.mockImplementation(async (url: string | URL) =>
      String(url).includes('/oauth/access_token')
        ? jsonResponse({ access_token: 'fb-token' })
        : jsonResponse({ id: 'fb-1', email: 'Fb@Example.com', first_name: 'Fb', last_name: 'User' }),
    );
    await expect(client.exchange(exchange)).resolves.toEqual({
      subject: 'fb-1',
      email: 'fb@example.com',
      emailVerified: true,
      firstName: 'Fb',
      lastName: 'User',
    });
    const meCall = fetchMock.mock.calls.find(([url]) => String(url).includes('/me'))!;
    const me = new URL(String(meCall[0]));
    expect(me.searchParams.get('fields')).toBe('id,email,first_name,last_name');
    expect(me.searchParams.get('appsecret_proof')).toBe(createHmac('sha256', 'app-secret').update('fb-token').digest('hex'));
  });

  it('treats a profile without an email as unverified', async () => {
    fetchMock.mockImplementation(async (url: string | URL) =>
      String(url).includes('/oauth/access_token') ? jsonResponse({ access_token: 't' }) : jsonResponse({ id: 'fb-2' }),
    );
    await expect(client.exchange(exchange)).resolves.toMatchObject({ email: null, emailVerified: false });
  });

  it('fails when Graph rejects the token', async () => {
    fetchMock.mockImplementation(async (url: string | URL) =>
      String(url).includes('/oauth/access_token') ? jsonResponse({ access_token: 't' }) : jsonResponse({ error: {} }, { status: 400 }),
    );
    await expect(client.exchange(exchange)).rejects.toBeInstanceOf(OAuthProviderError);
  });
});

describe('oauth crypto', () => {
  it('computes the RFC 7636 S256 challenge', () => {
    expect(pkceChallenge('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
  });

  it('computes appsecret_proof as HMAC-SHA256 hex', () => {
    expect(appSecretProof('tok', 'sec')).toBe(createHmac('sha256', 'sec').update('tok').digest('hex'));
  });
});
