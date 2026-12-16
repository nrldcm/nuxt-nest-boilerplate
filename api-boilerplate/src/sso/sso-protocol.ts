import { createHash } from 'node:crypto';
import { ApiException } from '../common/http/api-exception.js';

/**
 * Scopes a client can be allowed:
 * - `openid`: an ID token and the userinfo endpoint (`sub`).
 * - `profile`, `email`, `roles`: those claims in the ID token and from userinfo.
 * - `offline_access`: a refresh token.
 * - `api`: the access token is accepted by this API's own routes, with the user's permissions.
 */
export const SSO_SCOPES = ['openid', 'profile', 'email', 'roles', 'offline_access', 'api', 'notifications'] as const;
export type SsoScope = (typeof SSO_SCOPES)[number];

export const SCOPE_CLAIM = 'scope';
export const CLIENT_ID_CLAIM = 'client_id';

export function parseScope(value: string | undefined): string[] {
  return [...new Set((value ?? '').split(' ').filter(Boolean))];
}

export function hasScope(claims: Record<string, unknown>, scope: SsoScope): boolean {
  const value = claims[SCOPE_CLAIM];
  return typeof value === 'string' && value.split(' ').includes(scope);
}

/** OAuth 2.0 / OIDC error codes the BFF turns into protocol responses (RFC 6749 §4.1.2.1, §5.2; OIDC Core §3.1.2.6). */
export type OAuthErrorCode =
  | 'invalid_request'
  | 'invalid_client'
  | 'invalid_grant'
  | 'unauthorized_client'
  | 'unsupported_grant_type'
  | 'unsupported_response_type'
  | 'invalid_scope'
  | 'access_denied'
  | 'login_required'
  | 'invalid_token'
  | 'insufficient_scope'
  | 'unsupported_token_type'
  | 'invalid_redirect_uri';

const STATUS: Record<OAuthErrorCode, number> = {
  invalid_request: 400,
  invalid_client: 401,
  invalid_grant: 400,
  unauthorized_client: 400,
  unsupported_grant_type: 400,
  unsupported_response_type: 400,
  invalid_scope: 400,
  access_denied: 403,
  login_required: 401,
  invalid_token: 401,
  insufficient_scope: 403,
  unsupported_token_type: 400,
  invalid_redirect_uri: 400,
};

/** `errorCode` carries the OAuth error; `extra.redirect` says whether the error may be sent to the client's redirect_uri. */
export class OAuthError extends ApiException {
  constructor(
    readonly code: OAuthErrorCode,
    description: string,
    options: { redirect?: boolean } = {},
  ) {
    super(STATUS[code], code, description, { extra: { oauth: true, redirect: options.redirect ?? false } });
  }
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', '[::1]', 'localhost']);
const CUSTOM_SCHEME = /^[a-z][a-z0-9+.-]*\.[a-z0-9+.-]+$/;

/**
 * Where a client may receive codes, compared exactly at sign-in. Allowed: `https:`; `http:` on a loopback address;
 * and, for public (native) clients only, a reverse-domain custom scheme such as `com.example.app:/callback`
 * (RFC 8252 §7.1). Never a fragment, credentials or a wildcard.
 */
export function redirectUriProblem(value: string, clientType: 'confidential' | 'public'): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return 'is not an absolute URL';
  }
  if (value.length > 1024) return 'is longer than 1024 characters';
  if (url.hash || value.includes('#')) return 'must not contain a fragment';
  if (url.username || url.password) return 'must not contain credentials';
  if (value.includes('*')) return 'must not contain wildcards';
  const scheme = url.protocol.slice(0, -1);
  if (scheme === 'https') return url.hostname ? null : 'needs a host';
  if (scheme === 'http') return LOOPBACK_HOSTS.has(url.hostname) ? null : 'http is only allowed on a loopback address; use https';
  if (clientType === 'public' && CUSTOM_SCHEME.test(scheme)) return null;
  return clientType === 'public'
    ? 'must use https, http on a loopback address, or a reverse-domain scheme such as com.example.app'
    : 'must use https, or http on a loopback address';
}

/** `at_hash` (OIDC Core §3.1.3.6): left half of the SHA-256 of the access token, for ES256. */
export function accessTokenHash(accessToken: string): string {
  const digest = createHash('sha256').update(accessToken, 'ascii').digest();
  return digest.subarray(0, digest.length / 2).toString('base64url');
}
