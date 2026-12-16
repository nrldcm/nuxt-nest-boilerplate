import { createHash, createPrivateKey, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';

/**
 * A software authenticator for tests: an ES256 key pair, `none` attestation, a use counter. It answers the way a
 * phone, a laptop or a security key does, so the real WebAuthn checks run on real bytes.
 */

const b64 = (bytes: Uint8Array | Buffer) => Buffer.from(bytes).toString('base64url');

// ---- a tiny CBOR writer (what an attestation object and a COSE key need) ----------------------------------------

type Cbor = number | string | Uint8Array | Buffer | Map<number | string, Cbor>;

function head(major: number, value: number): Buffer {
  if (value < 24) return Buffer.from([(major << 5) | value]);
  if (value < 256) return Buffer.from([(major << 5) | 24, value]);
  if (value < 65_536) return Buffer.from([(major << 5) | 25, value >> 8, value & 255]);
  throw new Error('too long for this writer');
}

function cbor(value: Cbor): Buffer {
  if (typeof value === 'number') return value >= 0 ? head(0, value) : head(1, -1 - value);
  if (typeof value === 'string') {
    const bytes = Buffer.from(value, 'utf8');
    return Buffer.concat([head(3, bytes.length), bytes]);
  }
  if (value instanceof Map) {
    return Buffer.concat([head(5, value.size), ...[...value].flatMap(([k, v]) => [cbor(k), cbor(v)])]);
  }
  const bytes = Buffer.from(value);
  return Buffer.concat([head(2, bytes.length), bytes]);
}

export const FLAGS = { userPresent: 0x01, userVerified: 0x04, backupEligible: 0x08, backedUp: 0x10, attested: 0x40 } as const;

export interface CeremonyOptions {
  /** The page the browser says it is on. Defaults to the web app of the tests. */
  origin?: string;
  /** The domain the options named; the authenticator signs its hash. */
  rpId?: string;
  /** Whether the device checked the person (fingerprint, face, PIN). */
  userVerified?: boolean;
  /** Add the "backup eligible" and "backed up" flags, like a synced passkey. */
  synced?: boolean;
  /** Use this counter instead of counting up (an authenticator that does not count answers 0). */
  counter?: number;
  /** Sign this challenge instead of the one in the options. */
  challenge?: string;
  /** Leave the user handle out of the answer. */
  omitUserHandle?: boolean;
}

export const TEST_ORIGIN = 'http://localhost:3001';

interface CreationOptions {
  challenge: string;
  rp: { id?: string };
  user: { id: string };
}

interface RequestOptions {
  challenge: string;
  rpId?: string;
}

export class SoftwareAuthenticator {
  readonly credentialId = randomBytes(32);
  readonly publicKey: KeyObject;
  private readonly privateKey: KeyObject;
  /** The handle the options gave at registration; returned on a sign-in without an email. */
  userHandle = '';
  counter = 0;
  /** Whether the passkey syncs: reported by every answer, as real authenticators do. */
  private synced = false;

  constructor() {
    const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    this.publicKey = pair.publicKey;
    this.privateKey = createPrivateKey(pair.privateKey.export({ type: 'pkcs8', format: 'pem' }));
  }

  get id(): string {
    return b64(this.credentialId);
  }

  private rpIdHash(rpId: string): Buffer {
    return createHash('sha256').update(rpId).digest();
  }

  private coseKey(): Buffer {
    const jwk = this.publicKey.export({ format: 'jwk' }) as { x: string; y: string };
    return cbor(new Map<number | string, Cbor>([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x, 'base64url')], [-3, Buffer.from(jwk.y, 'base64url')]]));
  }

  private flags(options: CeremonyOptions, attested: boolean): number {
    return FLAGS.userPresent | (options.userVerified === false ? 0 : FLAGS.userVerified) | (options.synced ?? this.synced ? FLAGS.backupEligible | FLAGS.backedUp : 0) | (attested ? FLAGS.attested : 0);
  }

  /** The answer to `navigator.credentials.create()`. */
  create(creation: CreationOptions, options: CeremonyOptions = {}) {
    this.userHandle = creation.user.id;
    this.synced = options.synced === true;
    this.counter = options.counter ?? 0;
    const rpId = options.rpId ?? creation.rp.id ?? 'localhost';
    const counter = Buffer.alloc(4);
    counter.writeUInt32BE(this.counter);
    const credentialIdLength = Buffer.alloc(2);
    credentialIdLength.writeUInt16BE(this.credentialId.length);
    const authData = Buffer.concat([this.rpIdHash(rpId), Buffer.from([this.flags(options, true)]), counter, Buffer.alloc(16), credentialIdLength, this.credentialId, this.coseKey()]);
    const attestationObject = cbor(new Map<number | string, Cbor>([['fmt', 'none'], ['attStmt', new Map()], ['authData', authData]]));
    const clientData = JSON.stringify({ type: 'webauthn.create', challenge: options.challenge ?? creation.challenge, origin: options.origin ?? TEST_ORIGIN, crossOrigin: false });
    return {
      id: this.id,
      rawId: this.id,
      type: 'public-key' as const,
      response: { clientDataJSON: b64(Buffer.from(clientData)), attestationObject: b64(attestationObject), transports: ['internal'] },
      clientExtensionResults: {},
      authenticatorAttachment: 'platform',
    };
  }

  /** The answer to `navigator.credentials.get()`. The counter goes up by one unless told otherwise. */
  get(request: RequestOptions, options: CeremonyOptions = {}) {
    this.counter = options.counter ?? this.counter + 1;
    const rpId = options.rpId ?? request.rpId ?? 'localhost';
    const counter = Buffer.alloc(4);
    counter.writeUInt32BE(this.counter);
    const authData = Buffer.concat([this.rpIdHash(rpId), Buffer.from([this.flags(options, false)]), counter]);
    const clientData = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge: options.challenge ?? request.challenge, origin: options.origin ?? TEST_ORIGIN, crossOrigin: false }));
    const signature = sign('sha256', Buffer.concat([authData, createHash('sha256').update(clientData).digest()]), { key: this.privateKey, dsaEncoding: 'der' });
    return {
      id: this.id,
      rawId: this.id,
      type: 'public-key' as const,
      response: {
        clientDataJSON: b64(clientData),
        authenticatorData: b64(authData),
        signature: b64(signature),
        ...(options.omitUserHandle || !this.userHandle ? {} : { userHandle: this.userHandle }),
      },
      clientExtensionResults: {},
      authenticatorAttachment: 'platform',
    };
  }
}
