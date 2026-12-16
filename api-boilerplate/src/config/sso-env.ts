import { createPrivateKey, createPublicKey, type KeyObject } from 'node:crypto';
import { z } from 'zod';

export interface SsoSigningKey {
  kid: string;
  privateKey: KeyObject;
  publicKey: KeyObject;
}

const KID = /^[A-Za-z0-9_-]{1,32}$/;

/**
 * `kid:base64url(PKCS#8 DER of a P-256 private key)`, comma-separated. The first key signs ID tokens; every key is
 * published in the JWKS, so a new key can be added first and the old one removed once its tokens have expired.
 */
export function parseSsoSigningKeys(value: string): SsoSigningKey[] {
  const entries = value
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
  const keys: SsoSigningKey[] = [];
  for (const entry of entries) {
    const separator = entry.indexOf(':');
    const kid = separator > 0 ? entry.slice(0, separator) : '';
    if (!KID.test(kid)) throw new Error('each entry is kid:key, with a kid of 1-32 letters, digits, dashes or underscores');
    if (keys.some((key) => key.kid === kid)) throw new Error(`the kid "${kid}" is listed twice`);
    let privateKey: KeyObject;
    try {
      privateKey = createPrivateKey({ key: Buffer.from(entry.slice(separator + 1), 'base64url'), format: 'der', type: 'pkcs8' });
    } catch {
      throw new Error(`the key "${kid}" is not a base64url PKCS#8 private key (node scripts/generate-sso-key.mjs)`);
    }
    if (privateKey.asymmetricKeyType !== 'ec' || privateKey.asymmetricKeyDetails?.namedCurve !== 'prime256v1') {
      throw new Error(`the key "${kid}" must be a P-256 (ES256) key`);
    }
    keys.push({ kid, privateKey, publicKey: createPublicKey(privateKey) });
  }
  return keys;
}

export const ssoEnvShape = {
  /** The public origin that hosts the sign-in page and the /oauth2 endpoints, e.g. https://secure.example.com. */
  SSO_ISSUER: z
    .url({ protocol: /^https?$/ })
    .refine((value) => {
      const url = new URL(value);
      return url.pathname === '/' && !url.search && !url.hash && !value.endsWith('/');
    }, 'must be an origin without a path or trailing slash, e.g. https://secure.example.com')
    .optional(),
  SSO_SIGNING_KEYS: z.string().default(''),
  SSO_CODE_TTL_SECONDS: z.coerce.number().int().min(10).max(600).default(60),
  SSO_ID_TOKEN_TTL: z
    .string()
    .regex(/^\d+(s|m|h)$/, 'expected a duration such as 5m')
    .default('5m'),
  /**
   * Lets client apps call the API directly with the access tokens they got through SSO, without the BFF's request
   * signature and response encryption. Only for an API that is published on purpose.
   */
  SSO_DIRECT_API_ACCESS: z.stringbool().default(false),
};

interface SsoEnvFields {
  NODE_ENV: string;
  SSO_ISSUER?: string | undefined;
  SSO_SIGNING_KEYS: string;
}

export function refineSsoEnv(env: SsoEnvFields, ctx: z.RefinementCtx): void {
  let keys: SsoSigningKey[] = [];
  try {
    keys = parseSsoSigningKeys(env.SSO_SIGNING_KEYS);
  } catch (error) {
    ctx.addIssue({ code: 'custom', path: ['SSO_SIGNING_KEYS'], message: error instanceof Error ? error.message : 'invalid' });
    return;
  }
  if (keys.length > 0 && !env.SSO_ISSUER) {
    ctx.addIssue({ code: 'custom', path: ['SSO_ISSUER'], message: 'required when SSO_SIGNING_KEYS is set' });
  }
  if (env.NODE_ENV === 'production' && env.SSO_ISSUER && !env.SSO_ISSUER.startsWith('https://')) {
    ctx.addIssue({ code: 'custom', path: ['SSO_ISSUER'], message: 'must be https in production' });
  }
}
