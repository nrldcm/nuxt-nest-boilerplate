import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  randomBytes,
  type KeyObject,
} from 'node:crypto';

export const JWE_ALG = 'ECDH-ES';
export const JWE_ENC = 'A256GCM';

const KEY_BITS = 256;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const COORDINATE = /^[A-Za-z0-9_-]{43}$/;
const BASE64URL = /^[A-Za-z0-9_-]*$/;
const KID = /^[A-Za-z0-9_-]{8,64}$/;
const RESERVED_HEADERS = new Set(['alg', 'enc', 'kid', 'epk']);

export interface P256PublicJwk {
  kty: 'EC';
  crv: 'P-256';
  x: string;
  y: string;
  kid?: string;
}

export interface JweHeader {
  alg: string;
  enc: string;
  kid?: string;
  epk: P256PublicJwk;
  [name: string]: unknown;
}

export class JweError extends Error {
  override readonly name = 'JweError';
}

export function toBase64Url(data: Uint8Array | string): string {
  return Buffer.from(data).toString('base64url');
}

function fromBase64Url(value: string, what: string): Buffer {
  if (!BASE64URL.test(value) || value.length % 4 === 1) throw new JweError(`${what} is not base64url`);
  const bytes = Buffer.from(value, 'base64url');
  if (bytes.toString('base64url') !== value) throw new JweError(`${what} is not canonical base64url`);
  return bytes;
}

function uint32(value: number): Buffer {
  const out = Buffer.alloc(4);
  out.writeUInt32BE(value);
  return out;
}

function lengthPrefixed(data: Uint8Array): Buffer {
  return Buffer.concat([uint32(data.length), data]);
}

/** Concat KDF, RFC 7518 §4.6.2 with SHA-256; one round covers the 256-bit keys used here. */
export function concatKdf(
  sharedSecret: Uint8Array,
  algorithmId: string,
  keyBits: number,
  partyUInfo: Uint8Array = new Uint8Array(),
  partyVInfo: Uint8Array = new Uint8Array(),
): Buffer {
  if (keyBits <= 0 || keyBits > 256 || keyBits % 8 !== 0) throw new JweError('unsupported key length');
  const digest = createHash('sha256')
    .update(uint32(1))
    .update(sharedSecret)
    .update(lengthPrefixed(Buffer.from(algorithmId, 'ascii')))
    .update(lengthPrefixed(partyUInfo))
    .update(lengthPrefixed(partyVInfo))
    .update(uint32(keyBits))
    .digest();
  return digest.subarray(0, keyBits / 8);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Validates an untrusted P-256 public JWK and returns the key. Rejects private parts, other curves and off-curve points. */
export function importPublicJwk(input: unknown, options: { requireKid?: boolean } = {}): { key: KeyObject; jwk: P256PublicJwk } {
  if (!isPlainObject(input)) throw new JweError('key must be a JSON object');
  const { kty, crv, x, y, kid } = input;
  const extra = Object.keys(input).filter((name) => !['kty', 'crv', 'x', 'y', 'kid'].includes(name));
  if (extra.length > 0) throw new JweError(extra.includes('d') ? 'key must not contain a private part' : 'unexpected key members');
  if (kty !== 'EC') throw new JweError('kty must be EC');
  if (crv !== 'P-256') throw new JweError('crv must be P-256');
  if (typeof x !== 'string' || !COORDINATE.test(x) || typeof y !== 'string' || !COORDINATE.test(y)) {
    throw new JweError('x and y must be 32-byte base64url coordinates');
  }
  if (kid !== undefined && (typeof kid !== 'string' || !KID.test(kid))) throw new JweError('kid must be 8-64 characters of [A-Za-z0-9_-]');
  if (kid === undefined && options.requireKid) throw new JweError('kid is required');
  let key: KeyObject;
  try {
    key = createPublicKey({ key: { kty, crv, x, y }, format: 'jwk' });
  } catch {
    throw new JweError('point is not on the P-256 curve');
  }
  return { key, jwk: { kty, crv, x, y, ...(kid === undefined ? {} : { kid }) } };
}

function exportPublicJwk(key: KeyObject): P256PublicJwk {
  const { kty, crv, x, y } = key.export({ format: 'jwk' });
  return { kty: kty as 'EC', crv: crv as 'P-256', x: x!, y: y! };
}

/**
 * Encrypts to a P-256 public key as a JWE compact string (ECDH-ES direct, A256GCM) with a fresh ephemeral key.
 * `extraProtectedHeader` is merged into the protected header and authenticated; it cannot override alg, enc, kid or epk.
 */
export function encryptCompact(
  plaintext: string | Uint8Array,
  recipientJwk: unknown,
  extraProtectedHeader: Record<string, unknown> = {},
): string {
  const { key: recipient, jwk } = importPublicJwk(recipientJwk);
  const ephemeral = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const cek = concatKdf(diffieHellman({ privateKey: ephemeral.privateKey, publicKey: recipient }), JWE_ENC, KEY_BITS);

  const extras = Object.entries(extraProtectedHeader).filter(([name]) => !RESERVED_HEADERS.has(name));
  const header: JweHeader = {
    alg: JWE_ALG,
    enc: JWE_ENC,
    ...(jwk.kid === undefined ? {} : { kid: jwk.kid }),
    epk: exportPublicJwk(ephemeral.publicKey),
    ...Object.fromEntries(extras),
  };

  const protectedHeader = toBase64Url(JSON.stringify(header));
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', cek, iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(Buffer.from(protectedHeader, 'ascii'));
  const ciphertext = Buffer.concat([cipher.update(plaintext as Buffer), cipher.final()]);
  return `${protectedHeader}..${toBase64Url(iv)}.${toBase64Url(ciphertext)}.${toBase64Url(cipher.getAuthTag())}`;
}

/** Decrypts a compact JWE produced by `encryptCompact`. Throws `JweError` for anything malformed, tampered or not for this key. */
export function decryptCompact(jwe: string, privateKey: KeyObject): { plaintext: string; header: JweHeader } {
  const parts = jwe.split('.');
  if (parts.length !== 5) throw new JweError('not a compact JWE');
  const [protectedHeader, encryptedKey, iv, ciphertext, tag] = parts as [string, string, string, string, string];
  if (encryptedKey !== '') throw new JweError('direct key agreement carries no encrypted key');

  let header: unknown;
  try {
    header = JSON.parse(fromBase64Url(protectedHeader, 'header').toString('utf8'));
  } catch (error) {
    throw error instanceof JweError ? error : new JweError('header is not JSON');
  }
  if (!isPlainObject(header)) throw new JweError('header must be an object');
  if (header.alg !== JWE_ALG || header.enc !== JWE_ENC) throw new JweError('unsupported alg or enc');
  if ('zip' in header || 'crit' in header) throw new JweError('unsupported header parameter');
  const { key: ephemeral } = importPublicJwk(header.epk);

  const ivBytes = fromBase64Url(iv, 'iv');
  const tagBytes = fromBase64Url(tag, 'tag');
  if (ivBytes.length !== IV_BYTES || tagBytes.length !== TAG_BYTES) throw new JweError('bad iv or tag length');

  const cek = concatKdf(diffieHellman({ privateKey, publicKey: ephemeral }), JWE_ENC, KEY_BITS);
  const decipher = createDecipheriv('aes-256-gcm', cek, ivBytes, { authTagLength: TAG_BYTES });
  decipher.setAAD(Buffer.from(protectedHeader, 'ascii'));
  decipher.setAuthTag(tagBytes);
  try {
    const plaintext = Buffer.concat([decipher.update(fromBase64Url(ciphertext, 'ciphertext')), decipher.final()]).toString('utf8');
    return { plaintext, header: header as JweHeader };
  } catch {
    throw new JweError('authentication failed');
  }
}
