// The relying-party half of single sign-on: authorization code + PKCE, state and nonce, and the id_token checks.
// Node built-ins only. Everything that talks to the network takes `fetch` as a parameter, so the tests run offline.
import { createHash, createPublicKey, randomBytes, verify } from 'node:crypto'

export const b64url = (buffer) => Buffer.from(buffer).toString('base64url')
/** 256 bits of randomness, URL-safe: for state, nonce, PKCE verifier and session ids. */
export const randomToken = () => b64url(randomBytes(32))

/** PKCE (RFC 7636): keep `verifier` on the server, send `challenge` with the authorization request. */
export function pkce() {
  const verifier = randomToken()
  return { verifier, challenge: b64url(createHash('sha256').update(verifier).digest()) }
}

export function authorizationUrl(meta, { clientId, redirectUri, scope, state, nonce, challenge }) {
  const url = new URL(meta.authorization_endpoint)
  const params = { response_type: 'code', client_id: clientId, redirect_uri: redirectUri, scope, state, nonce, code_challenge: challenge, code_challenge_method: 'S256' }
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value)
  return url.toString()
}

/** A refusal from the provider. `code` is the OAuth error (`invalid_scope`, `invalid_client`, ...). */
export class ProviderError extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

/**
 * Checks what came back to the callback against what was stored when the person left: the error, the state (so the
 * answer belongs to this browser's request) and `iss` (RFC 9207, so it comes from the provider we asked).
 * Returns the code, or throws.
 */
export function checkCallback(query, expected) {
  if (query.get('error')) throw new ProviderError(query.get('error'), `The provider refused: ${query.get('error')} ${query.get('error_description') ?? ''}`.trim())
  if (!expected?.state || query.get('state') !== expected.state) throw new ProviderError('state_mismatch', 'The state does not match: this answer is not for this sign-in.')
  // The core always sends iss (RFC 9207). Without it we cannot tell who answered, so it is refused, not waved through.
  if (query.get('iss') !== expected.issuer) throw new ProviderError('issuer_mismatch', 'The answer comes from another issuer, or does not say where it comes from.')
  const code = query.get('code')
  if (!code) throw new Error('No code in the answer.')
  return code
}

/**
 * Verifies an ES256 id_token the way a client must (OpenID Connect Core 3.1.3.7): signature, iss, aud, azp, exp, nonce
 * and, when given, at_hash. `getKey(kid)` returns the public key (a KeyObject) from the provider's JWKS.
 */
export async function verifyIdToken(idToken, { issuer, clientId, nonce, accessToken, getKey, now = Date.now() }) {
  const [h, p, s] = String(idToken).split('.')
  if (!h || !p || !s) throw new Error('The id_token is not a token.')
  const header = JSON.parse(Buffer.from(h, 'base64url'))
  const claims = JSON.parse(Buffer.from(p, 'base64url'))
  if (header.alg !== 'ES256') throw new Error(`Unexpected signing algorithm ${header.alg}.`)
  const signed = verify('sha256', Buffer.from(`${h}.${p}`), { key: await getKey(header.kid), dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url'))
  if (!signed) throw new Error('The id_token signature is wrong.')
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud]
  const problems = []
  if (claims.iss !== issuer) problems.push('iss')
  if (!aud.includes(clientId)) problems.push('aud')
  if (claims.azp !== undefined && claims.azp !== clientId) problems.push('azp')
  if (!(claims.exp > Math.floor(now / 1000) - 30)) problems.push('exp')
  if (nonce !== undefined && claims.nonce !== nonce) problems.push('nonce')
  if (accessToken && claims.at_hash) {
    const digest = createHash('sha256').update(accessToken).digest()
    if (claims.at_hash !== b64url(digest.subarray(0, digest.length / 2))) problems.push('at_hash')
  }
  if (problems.length) throw new Error(`The id_token failed these checks: ${problems.join(', ')}.`)
  return claims
}

/** Discovery document and signing keys, fetched once and refetched when a key is not found. */
export function createProvider({ issuer, fetch = globalThis.fetch }) {
  let meta = null
  let jwks = null
  const discover = async () => {
    if (meta) return meta
    const res = await fetch(`${issuer}/.well-known/openid-configuration`)
    if (!res.ok) throw new Error(`Discovery failed (${res.status}). Is single sign-on switched on?`)
    meta = await res.json()
    if (meta.issuer !== issuer) throw new Error(`The provider says it is ${meta.issuer}, not ${issuer}.`)
    return meta
  }
  const getKey = async (kid, retry = true) => {
    const { jwks_uri } = await discover()
    jwks ??= await (await fetch(jwks_uri)).json()
    const jwk = jwks.keys.find((k) => k.kid === kid)
    if (!jwk && retry) {
      jwks = null
      return getKey(kid, false)
    }
    if (!jwk) throw new Error(`No signing key ${kid}.`)
    return createPublicKey({ key: jwk, format: 'jwk' })
  }

  /** The token endpoint. A confidential client sends its secret with HTTP Basic. */
  async function token(params, { clientId, clientSecret }) {
    const { token_endpoint } = await discover()
    const headers = { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }
    const body = new URLSearchParams(params)
    if (clientSecret) headers.authorization = `Basic ${Buffer.from(`${encodeURIComponent(clientId)}:${encodeURIComponent(clientSecret)}`).toString('base64')}`
    else body.set('client_id', clientId)
    const res = await fetch(token_endpoint, { method: 'POST', headers, body })
    const json = await res.json().catch(() => ({}))
    if (!res.ok) throw new ProviderError(json.error, `The token endpoint said ${json.error ?? res.status}: ${json.error_description ?? ''}`.trim())
    return json
  }

  return { discover, getKey, token }
}
