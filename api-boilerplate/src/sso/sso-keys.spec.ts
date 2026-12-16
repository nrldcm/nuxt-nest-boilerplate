import { createPublicKey, generateKeyPairSync } from 'node:crypto';
import { JwtVerifier } from '@nestjs/authentication';
import { parseSsoSigningKeys } from '../config/sso-env.js';
import * as config from '../config/env.js';
import { SsoKeys } from './sso-keys.js';

const ISSUER = 'https://secure.example.com';

function keyEntry(kid: string): string {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  return `${kid}:${privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64url')}`;
}

function setup(keys: string, options: { issuer?: string | undefined } = {}) {
  const issuer = 'issuer' in options ? options.issuer : ISSUER;
  vi.spyOn(config, 'env').mockReturnValue({
    SSO_SIGNING_KEYS: parseSsoSigningKeys(keys),
    SSO_ISSUER: issuer,
    SSO_ID_TOKEN_TTL: '5m',
  } as unknown as config.Env);
  return new SsoKeys();
}

describe('SsoKeys', () => {
  afterEach(() => vi.restoreAllMocks());

  it('is not configured without a key or an issuer', () => {
    expect(setup('').configured).toBe(false);
    expect(setup(keyEntry('a'), { issuer: undefined }).configured).toBe(false);
    expect(setup(keyEntry('a')).configured).toBe(true);
  });

  it('publishes every key as a public ES256 JWK, without the private part', () => {
    const { keys } = setup(`${keyEntry('new')},${keyEntry('old')}`).jwks();
    expect(keys.map((k) => k.kid)).toEqual(['new', 'old']);
    for (const key of keys) {
      expect(key).toMatchObject({ kty: 'EC', crv: 'P-256', use: 'sig', alg: 'ES256' });
      expect(key).not.toHaveProperty('d');
    }
  });

  it('signs ID tokens with the first key, verifiable from the JWKS', async () => {
    const keys = setup(`${keyEntry('new')},${keyEntry('old')}`);
    const token = keys.signIdToken('client-1', { sub: 'u1', nonce: 'n' });
    const header = JSON.parse(Buffer.from(token.split('.')[0]!, 'base64url').toString());
    expect(header).toMatchObject({ alg: 'ES256', kid: 'new' });

    const jwk = keys.jwks().keys.find((k) => k.kid === 'new')!;
    const verifier = new JwtVerifier({ key: createPublicKey({ key: { ...jwk }, format: 'jwk' }), algorithms: ['ES256'], issuer: ISSUER, audience: 'client-1' });
    const claims = await verifier.verify(token);
    expect(claims).toMatchObject({ iss: ISSUER, aud: 'client-1', sub: 'u1', nonce: 'n' });
    expect(claims.exp! - claims.iat!).toBe(300);
    expect(keys.idTokenTtlSeconds).toBe(300);
  });

  it('accepts its own ID tokens as id_token_hint and refuses others', async () => {
    // Same kid, different key: signed by someone else.
    const foreign = setup(keyEntry('k1')).signIdToken('client-1', { sub: 'u1' });
    const keys = setup(keyEntry('k1'));
    const token = keys.signIdToken('client-1', { sub: 'u1', sid: 's1' });
    await expect(keys.verifyIdTokenHint(token)).resolves.toMatchObject({ sub: 'u1', sid: 's1', aud: 'client-1' });
    await expect(keys.verifyIdTokenHint(foreign)).resolves.toBeNull();
    await expect(keys.verifyIdTokenHint('not.a.token')).resolves.toBeNull();
  });
});

describe('parseSsoSigningKeys', () => {
  it('refuses a key that is not P-256', () => {
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-384' });
    const entry = `k:${privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64url')}`;
    expect(() => parseSsoSigningKeys(entry)).toThrow('P-256');
  });

  it('refuses a malformed entry, a bad kid and a duplicate kid', () => {
    expect(() => parseSsoSigningKeys('k:not-a-key')).toThrow('PKCS#8');
    expect(() => parseSsoSigningKeys(`bad kid!:${keyEntry('x').split(':')[1]}`)).toThrow('kid');
    const entry = keyEntry('same');
    expect(() => parseSsoSigningKeys(`${entry},${entry}`)).toThrow('twice');
  });
});
