import { createPrivateKey, diffieHellman, generateKeyPairSync, type KeyObject } from 'node:crypto';
import { concatKdf, decryptCompact, encryptCompact, importPublicJwk, JweError, toBase64Url, type P256PublicJwk } from './jwe.js';

const RFC_ALICE = {
  kty: 'EC',
  crv: 'P-256',
  x: 'gI0GAILBdu7T53akrFmMyGcsF3n5dO7MmwNBHKW5SV0',
  y: 'SLW_xSffzlPWrHEVI30DHM_4egVwt3NQqeUD7nMFpps',
  d: '0_NxaRPUMQoAJt50Gz8YiTr8gRTwyEaCumd-MToTmIo',
} as const;
const RFC_BOB = {
  kty: 'EC',
  crv: 'P-256',
  x: 'weNJy2HscCSM6AEDTDg04biOvhFhyyWvOHQfeF_PxMQ',
  y: 'e8lnCO-AlStT-NJVX-crhB7QRYhiix03illJOVAOyck',
  d: 'VEmDZpDXXK8p8N0Cndsxs924q6nS1RXFASRl6BfUqdw',
} as const;

function clientKey(kid = 'client-key-0001'): { privateKey: KeyObject; jwk: P256PublicJwk } {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const { x, y } = publicKey.export({ format: 'jwk' });
  return { privateKey, jwk: { kty: 'EC', crv: 'P-256', x: x!, y: y!, kid } };
}

function parts(jwe: string): string[] {
  return jwe.split('.');
}

function flipFirstChar(value: string): string {
  return (value.startsWith('A') ? 'B' : 'A') + value.slice(1);
}

describe('concat KDF', () => {
  it('reproduces the RFC 7518 Appendix C ECDH-ES key agreement', () => {
    const alice = createPrivateKey({ key: RFC_ALICE, format: 'jwk' });
    const bob = createPrivateKey({ key: RFC_BOB, format: 'jwk' });
    const bobPublic = importPublicJwk({ kty: 'EC', crv: 'P-256', x: RFC_BOB.x, y: RFC_BOB.y }).key;
    const alicePublic = importPublicJwk({ kty: 'EC', crv: 'P-256', x: RFC_ALICE.x, y: RFC_ALICE.y }).key;

    const fromAlice = diffieHellman({ privateKey: alice, publicKey: bobPublic });
    const fromBob = diffieHellman({ privateKey: bob, publicKey: alicePublic });
    expect(fromAlice.equals(fromBob)).toBe(true);

    const derived = concatKdf(fromAlice, 'A128GCM', 128, Buffer.from('Alice'), Buffer.from('Bob'));
    expect(toBase64Url(derived)).toBe('VqqN6vgjbSBcIijNcacQGg');
  });

  it('is deterministic and separates algorithm ids and party info', () => {
    const z = Buffer.alloc(32, 7);
    expect(concatKdf(z, 'A256GCM', 256).equals(concatKdf(z, 'A256GCM', 256))).toBe(true);
    expect(concatKdf(z, 'A256GCM', 256).equals(concatKdf(z, 'A128GCM', 256))).toBe(false);
    expect(concatKdf(z, 'A256GCM', 256).equals(concatKdf(z, 'A256GCM', 256, Buffer.from('u')))).toBe(false);
    expect(concatKdf(z, 'A256GCM', 256)).toHaveLength(32);
  });

  it('rejects unsupported key lengths', () => {
    expect(() => concatKdf(Buffer.alloc(32), 'A256GCM', 512)).toThrow(JweError);
    expect(() => concatKdf(Buffer.alloc(32), 'A256GCM', 0)).toThrow(JweError);
  });
});

describe('importPublicJwk', () => {
  const { jwk } = clientKey();

  it('accepts a well-formed P-256 key', () => {
    expect(importPublicJwk(jwk).jwk).toEqual(jwk);
    expect(importPublicJwk({ ...jwk, kid: undefined }).jwk.kid).toBeUndefined();
  });

  it.each([
    ['a non-object', 'nope'],
    ['an array', []],
    ['a private part', { ...jwk, d: RFC_ALICE.d }],
    ['unexpected members', { ...jwk, use: 'enc' }],
    ['another key type', { ...jwk, kty: 'OKP' }],
    ['another curve', { ...jwk, crv: 'P-384' }],
    ['a short coordinate', { ...jwk, x: 'AAAA' }],
    ['a non-string coordinate', { ...jwk, y: 5 }],
    ['a bad kid', { ...jwk, kid: 'short' }],
    ['a kid with illegal characters', { ...jwk, kid: 'has space in it!' }],
    ['a point off the curve', { ...jwk, y: 'A'.repeat(43) }],
  ])('rejects %s', (_name, input) => {
    expect(() => importPublicJwk(input)).toThrow(JweError);
  });

  it('can require a kid', () => {
    const { kid: _kid, ...withoutKid } = jwk;
    expect(() => importPublicJwk(withoutKid, { requireKid: true })).toThrow('kid is required');
    expect(() => importPublicJwk(withoutKid)).not.toThrow();
  });
});

describe('encryptCompact / decryptCompact', () => {
  it('round-trips and authenticates the extra header', () => {
    const { privateKey, jwk } = clientKey();
    const jwe = encryptCompact('{"hello":"wörld ✓"}', jwk, { cty: 'json', rid: 'req-12345678', iat: 1797070000 });
    const [header, encryptedKey, iv, ciphertext, tag] = parts(jwe);
    expect(parts(jwe)).toHaveLength(5);
    expect(encryptedKey).toBe('');
    expect(Buffer.from(iv!, 'base64url')).toHaveLength(12);
    expect(Buffer.from(tag!, 'base64url')).toHaveLength(16);
    expect(ciphertext).not.toContain('hello');

    const result = decryptCompact(jwe, privateKey);
    expect(result.plaintext).toBe('{"hello":"wörld ✓"}');
    expect(result.header).toMatchObject({ alg: 'ECDH-ES', enc: 'A256GCM', kid: jwk.kid, cty: 'json', rid: 'req-12345678', iat: 1797070000 });
    expect(Object.keys(JSON.parse(Buffer.from(header!, 'base64url').toString()))).toEqual(['alg', 'enc', 'kid', 'epk', 'cty', 'rid', 'iat']);
    expect(result.header.epk).toMatchObject({ kty: 'EC', crv: 'P-256' });
    expect(result.header.epk).not.toHaveProperty('d');
  });

  it('accepts binary plaintext and an empty string', () => {
    const { privateKey, jwk } = clientKey();
    expect(decryptCompact(encryptCompact(Buffer.from('abc'), jwk), privateKey).plaintext).toBe('abc');
    expect(decryptCompact(encryptCompact('', jwk), privateKey).plaintext).toBe('');
  });

  it('uses a fresh ephemeral key and IV for every message', () => {
    const { jwk } = clientKey();
    const a = encryptCompact('same', jwk);
    const b = encryptCompact('same', jwk);
    const epk = (jwe: string) => JSON.parse(Buffer.from(parts(jwe)[0]!, 'base64url').toString()).epk.x as string;
    expect(epk(a)).not.toBe(epk(b));
    expect(parts(a)[2]).not.toBe(parts(b)[2]);
    expect(parts(a)[3]).not.toBe(parts(b)[3]);
  });

  it('does not let extra header members override the protocol fields', () => {
    const { privateKey, jwk } = clientKey();
    const jwe = encryptCompact('x', jwk, { alg: 'dir', enc: 'A128GCM', kid: 'evil-kid-0001', epk: {} });
    expect(decryptCompact(jwe, privateKey).header).toMatchObject({ alg: 'ECDH-ES', enc: 'A256GCM', kid: jwk.kid });
  });

  it('omits kid when the recipient key has none', () => {
    const { privateKey, jwk } = clientKey();
    const { kid: _kid, ...withoutKid } = jwk;
    expect(decryptCompact(encryptCompact('x', withoutKid), privateKey).header.kid).toBeUndefined();
  });

  it('refuses to encrypt to an invalid key', () => {
    expect(() => encryptCompact('x', { kty: 'EC', crv: 'P-384', x: 'a', y: 'b' })).toThrow(JweError);
  });

  describe('tampering', () => {
    const { privateKey, jwk } = clientKey();
    const jwe = encryptCompact('{"secret":true}', jwk, { cty: 'json', rid: 'req-12345678' });
    const swap = (index: number, value: string) => parts(jwe).map((part, i) => (i === index ? value : part)).join('.');

    it('rejects a modified header', () => {
      const header = JSON.parse(Buffer.from(parts(jwe)[0]!, 'base64url').toString());
      const forged = toBase64Url(JSON.stringify({ ...header, rid: 'req-other-id' }));
      expect(() => decryptCompact(swap(0, forged), privateKey)).toThrow('authentication failed');
    });

    it.each([
      ['iv', 2],
      ['ciphertext', 3],
      ['tag', 4],
    ])('rejects a modified %s', (_name, index) => {
      expect(() => decryptCompact(swap(index, flipFirstChar(parts(jwe)[index]!)), privateKey)).toThrow(JweError);
    });

    it('rejects a swapped epk', () => {
      const header = JSON.parse(Buffer.from(parts(jwe)[0]!, 'base64url').toString());
      const other = encryptCompact('x', jwk);
      const otherEpk = JSON.parse(Buffer.from(parts(other)[0]!, 'base64url').toString()).epk;
      expect(() => decryptCompact(swap(0, toBase64Url(JSON.stringify({ ...header, epk: otherEpk }))), privateKey)).toThrow('authentication failed');
    });

    it('rejects a different recipient key', () => {
      expect(() => decryptCompact(jwe, clientKey().privateKey)).toThrow('authentication failed');
    });

    it('rejects malformed structure', () => {
      expect(() => decryptCompact('a.b.c', privateKey)).toThrow('not a compact JWE');
      expect(() => decryptCompact(swap(1, 'AAAA'), privateKey)).toThrow('no encrypted key');
      expect(() => decryptCompact(swap(2, 'AAAA'), privateKey)).toThrow('bad iv or tag length');
      expect(() => decryptCompact(swap(3, '***'), privateKey)).toThrow(JweError);
      expect(() => decryptCompact(swap(0, '***'), privateKey)).toThrow(JweError);
      expect(() => decryptCompact(swap(0, toBase64Url('not json')), privateKey)).toThrow('header is not JSON');
      expect(() => decryptCompact(swap(0, toBase64Url('[]')), privateKey)).toThrow('header must be an object');
    });

    it.each([
      ['alg', { alg: 'dir' }],
      ['enc', { enc: 'A128GCM' }],
    ])('rejects an unexpected %s', (_name, override) => {
      const header = JSON.parse(Buffer.from(parts(jwe)[0]!, 'base64url').toString());
      expect(() => decryptCompact(swap(0, toBase64Url(JSON.stringify({ ...header, ...override }))), privateKey)).toThrow('unsupported alg or enc');
    });

    it.each([['zip', { zip: 'DEF' }], ['crit', { crit: ['exp'] }]])('rejects the %s header parameter', (_name, extra) => {
      const header = JSON.parse(Buffer.from(parts(jwe)[0]!, 'base64url').toString());
      expect(() => decryptCompact(swap(0, toBase64Url(JSON.stringify({ ...header, ...extra }))), privateKey)).toThrow('unsupported header parameter');
    });

    it('rejects non-canonical base64url, where spare trailing bits would allow undetected mutation', () => {
      const tag = parts(jwe)[4]!;
      expect(tag).toHaveLength(22);
      const last = tag.at(-1)!;
      const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
      const mutated = alphabet[(alphabet.indexOf(last) + 1) % 64]!;
      expect(Buffer.from(tag.slice(0, -1) + mutated, 'base64url').equals(Buffer.from(tag, 'base64url'))).toBe(true);
      expect(() => decryptCompact(swap(4, tag.slice(0, -1) + mutated), privateKey)).toThrow(JweError);
      expect(() => decryptCompact(swap(4, tag.slice(0, 21)), privateKey)).toThrow(JweError);
    });

    it('rejects an invalid epk', () => {
      const header = JSON.parse(Buffer.from(parts(jwe)[0]!, 'base64url').toString());
      const bad = toBase64Url(JSON.stringify({ ...header, epk: { ...header.epk, d: 'x' } }));
      expect(() => decryptCompact(swap(0, bad), privateKey)).toThrow(JweError);
    });
  });
});
