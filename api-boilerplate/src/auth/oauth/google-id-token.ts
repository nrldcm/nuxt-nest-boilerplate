import { createPublicKey, verify, type KeyObject } from 'node:crypto';
import { safeEqual } from './oauth-crypto.js';

export const GOOGLE_JWKS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const ISSUERS = new Set(['https://accounts.google.com', 'accounts.google.com']);
const CLOCK_SKEW_S = 60;
const REFETCH_COOLDOWN_MS = 30_000;
const DEFAULT_TTL_MS = 3_600_000;

export class IdTokenError extends Error {}

export interface GoogleIdentity {
  subject: string;
  email: string | null;
  emailVerified: boolean;
  firstName: string | null;
  lastName: string | null;
}

interface Jwk {
  kid?: string;
  kty?: string;
  alg?: string;
  use?: string;
  n?: string;
  e?: string;
}

/** Google's signing keys, cached by `kid` for the lifetime the response allows. A kid miss refetches, rate-limited. */
export class GoogleJwksCache {
  private keys = new Map<string, KeyObject>();
  private expiresAt = 0;
  private fetchedAt = 0;
  private pending: Promise<void> | null = null;

  constructor(private readonly url = GOOGLE_JWKS_URL) {}

  reset(): void {
    this.keys.clear();
    this.expiresAt = 0;
    this.fetchedAt = 0;
  }

  async key(kid: string, now = Date.now()): Promise<KeyObject | undefined> {
    if (now >= this.expiresAt || (!this.keys.has(kid) && now - this.fetchedAt > REFETCH_COOLDOWN_MS)) await this.refresh(now);
    return this.keys.get(kid);
  }

  private refresh(now: number): Promise<void> {
    this.pending ??= this.load(now).finally(() => {
      this.pending = null;
    });
    return this.pending;
  }

  private async load(now: number): Promise<void> {
    const response = await fetch(this.url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw new IdTokenError(`JWKS fetch failed with ${response.status}`);
    const body = (await response.json()) as { keys?: Jwk[] };
    const next = new Map<string, KeyObject>();
    for (const jwk of body.keys ?? []) {
      if (!jwk.kid || jwk.kty !== 'RSA' || (jwk.alg && jwk.alg !== 'RS256') || (jwk.use && jwk.use !== 'sig')) continue;
      try {
        next.set(jwk.kid, createPublicKey({ key: { kty: 'RSA', n: jwk.n, e: jwk.e }, format: 'jwk' }));
      } catch {
        continue;
      }
    }
    const maxAge = /max-age=(\d+)/.exec(response.headers.get('cache-control') ?? '')?.[1];
    this.keys = next;
    this.fetchedAt = now;
    this.expiresAt = now + (maxAge ? Number(maxAge) * 1000 : DEFAULT_TTL_MS);
  }
}

const decodePart = (part: string): Record<string, unknown> => {
  try {
    const value: unknown = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
    if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
  } catch {
    // falls through
  }
  throw new IdTokenError('malformed token');
};

export interface VerifyOptions {
  clientId: string;
  nonce: string;
  jwks: GoogleJwksCache;
  now?: number;
}

export async function verifyGoogleIdToken(idToken: string, options: VerifyOptions): Promise<GoogleIdentity> {
  const parts = idToken.split('.');
  if (parts.length !== 3 || parts.some((p) => !p)) throw new IdTokenError('malformed token');
  const [headerPart, payloadPart, signaturePart] = parts as [string, string, string];
  const header = decodePart(headerPart);
  if (header.alg !== 'RS256') throw new IdTokenError('unsupported algorithm');
  if (typeof header.kid !== 'string') throw new IdTokenError('missing kid');

  const nowMs = options.now ?? Date.now();
  const key = await options.jwks.key(header.kid, nowMs);
  if (!key) throw new IdTokenError('unknown signing key');
  const valid = verify('RSA-SHA256', Buffer.from(`${headerPart}.${payloadPart}`), key, Buffer.from(signaturePart, 'base64url'));
  if (!valid) throw new IdTokenError('bad signature');

  const claims = decodePart(payloadPart);
  const now = Math.floor(nowMs / 1000);
  if (typeof claims.iss !== 'string' || !ISSUERS.has(claims.iss)) throw new IdTokenError('wrong issuer');
  const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!audience.includes(options.clientId)) throw new IdTokenError('wrong audience');
  if (audience.length > 1 && claims.azp !== options.clientId) throw new IdTokenError('wrong authorized party');
  if (typeof claims.exp !== 'number' || claims.exp + CLOCK_SKEW_S < now) throw new IdTokenError('token expired');
  if (typeof claims.iat !== 'number' || claims.iat - CLOCK_SKEW_S > now) throw new IdTokenError('token issued in the future');
  if (typeof claims.nonce !== 'string' || !safeEqual(claims.nonce, options.nonce)) throw new IdTokenError('nonce mismatch');
  if (typeof claims.sub !== 'string' || !claims.sub) throw new IdTokenError('missing subject');

  return {
    subject: claims.sub,
    email: typeof claims.email === 'string' ? claims.email.toLowerCase() : null,
    emailVerified: claims.email_verified === true || claims.email_verified === 'true',
    firstName: typeof claims.given_name === 'string' ? claims.given_name : null,
    lastName: typeof claims.family_name === 'string' ? claims.family_name : null,
  };
}
