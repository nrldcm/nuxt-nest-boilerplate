import { afterEach, beforeEach, vi } from 'vitest';
import { GoogleJwksCache, IdTokenError, verifyGoogleIdToken } from './google-id-token.js';
import { jsonResponse, makeKey, signJwt } from './oauth-test-keys.js';

const CLIENT_ID = 'client-123.apps.googleusercontent.com';
const NONCE = 'nonce-abc';
const NOW = 1_800_000_000_000;

describe('verifyGoogleIdToken', () => {
  const key = makeKey('kid-1');
  const other = makeKey('kid-1');
  const fetchMock = vi.fn();
  let jwks: GoogleJwksCache;

  const claims = (extra: Record<string, unknown> = {}) => ({
    iss: 'https://accounts.google.com',
    aud: CLIENT_ID,
    sub: '1234567890',
    email: 'Person@Example.com',
    email_verified: true,
    given_name: 'Per',
    family_name: 'Son',
    nonce: NONCE,
    iat: NOW / 1000 - 10,
    exp: NOW / 1000 + 3000,
    ...extra,
  });
  const verifyToken = (token: string) => verifyGoogleIdToken(token, { clientId: CLIENT_ID, nonce: NONCE, jwks, now: NOW });

  beforeEach(() => {
    fetchMock.mockReset();
    fetchMock.mockImplementation(async () => jsonResponse({ keys: [key.jwk] }, { headers: { 'cache-control': 'public, max-age=3600' } }));
    vi.stubGlobal('fetch', fetchMock);
    jwks = new GoogleJwksCache();
  });
  afterEach(() => vi.unstubAllGlobals());

  it('accepts a valid token and normalizes the email', async () => {
    await expect(verifyToken(signJwt(key, claims()))).resolves.toEqual({
      subject: '1234567890',
      email: 'person@example.com',
      emailVerified: true,
      firstName: 'Per',
      lastName: 'Son',
    });
  });

  it('accepts the bare accounts.google.com issuer', async () => {
    await expect(verifyToken(signJwt(key, claims({ iss: 'accounts.google.com' })))).resolves.toMatchObject({ subject: '1234567890' });
  });

  it('caches keys by kid across verifications', async () => {
    await verifyToken(signJwt(key, claims()));
    await verifyToken(signJwt(key, claims()));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('rejects a bad signature', async () => {
    await expect(verifyToken(signJwt(other, claims()))).rejects.toThrow('bad signature');
  });

  it('rejects a tampered payload', async () => {
    const [h, , s] = signJwt(key, claims()).split('.');
    const forged = Buffer.from(JSON.stringify(claims({ sub: 'attacker' }))).toString('base64url');
    await expect(verifyToken(`${h}.${forged}.${s}`)).rejects.toThrow('bad signature');
  });

  it('rejects a wrong audience, also inside an array without a matching azp', async () => {
    await expect(verifyToken(signJwt(key, claims({ aud: 'someone-else' })))).rejects.toThrow('wrong audience');
    await expect(verifyToken(signJwt(key, claims({ aud: [CLIENT_ID, 'other'], azp: 'other' })))).rejects.toThrow('wrong authorized party');
  });

  it('rejects a wrong issuer', async () => {
    await expect(verifyToken(signJwt(key, claims({ iss: 'https://evil.example.com' })))).rejects.toThrow('wrong issuer');
  });

  it('rejects an expired token', async () => {
    await expect(verifyToken(signJwt(key, claims({ exp: NOW / 1000 - 120 })))).rejects.toThrow('expired');
  });

  it('rejects a token issued in the future', async () => {
    await expect(verifyToken(signJwt(key, claims({ iat: NOW / 1000 + 600 })))).rejects.toThrow('future');
  });

  it('rejects a nonce mismatch and a missing nonce', async () => {
    await expect(verifyToken(signJwt(key, claims({ nonce: 'other' })))).rejects.toThrow('nonce mismatch');
    const { nonce: _, ...without } = claims();
    await expect(verifyToken(signJwt(key, without))).rejects.toThrow('nonce mismatch');
  });

  it('reports an unverified email instead of trusting it', async () => {
    await expect(verifyToken(signJwt(key, claims({ email_verified: false })))).resolves.toMatchObject({ emailVerified: false });
    await expect(verifyToken(signJwt(key, claims({ email_verified: undefined })))).resolves.toMatchObject({ emailVerified: false });
  });

  it('rejects other algorithms and unknown keys', async () => {
    await expect(verifyToken(signJwt(key, claims(), { alg: 'none' }))).rejects.toThrow('unsupported algorithm');
    await expect(verifyToken(signJwt(key, claims(), { alg: 'HS256' }))).rejects.toThrow('unsupported algorithm');
    await expect(verifyToken(signJwt({ ...key, kid: 'unknown' }, claims()))).rejects.toThrow('unknown signing key');
  });

  it('rejects malformed tokens', async () => {
    await expect(verifyToken('a.b')).rejects.toBeInstanceOf(IdTokenError);
    await expect(verifyToken('a.b.c')).rejects.toBeInstanceOf(IdTokenError);
  });

  it('fails when the JWKS cannot be fetched', async () => {
    fetchMock.mockResolvedValue(new Response('no', { status: 500 }));
    await expect(verifyToken(signJwt(key, claims()))).rejects.toThrow('JWKS fetch failed');
  });
});
