import type { H3Event } from 'h3'
import { getEnv } from './env'
import { RpcFailure } from './errors'
import type { Upstream } from './upstream'

/**
 * The BFF side of single sign-on: this app is the public OpenID Connect issuer, and these helpers turn the browser and
 * client requests of the /oauth2 endpoints into calls to the API's /sso endpoints, and API errors into OAuth answers.
 */

/** The authorization request as the API expects it (camelCase), read from the /oauth2/authorize query. */
export interface AuthorizeRequest {
  clientId: string
  redirectUri: string
  responseType?: string
  scope?: string
  state?: string
  nonce?: string
  codeChallenge?: string
  codeChallengeMethod?: string
  prompt?: string
  maxAge?: number
}

export interface SsoFlowData {
  request?: AuthorizeRequest
  /** prompt=login: the user must sign in again before a code is issued. */
  reauth?: boolean
  /** This site's sign-in was ended for this request, so the next one is fresh and max_age is already met. */
  signedInAgain?: boolean
}

const SSO_FLOW_SECONDS = 600
const MAX_PARAM = 2048

export async function getSsoFlow(event: H3Event) {
  const env = getEnv()
  return await useSession<SsoFlowData>(event, {
    name: env.cookieSecure ? '__Host-sso' : 'sso',
    password: env.sessionPassword,
    maxAge: SSO_FLOW_SECONDS,
    sessionHeader: false,
    // Lax: the cookie must survive the top-level navigation back from the login page and from social providers.
    // Path=/ because the __Host- prefix requires it.
    cookie: { httpOnly: true, secure: env.cookieSecure, sameSite: 'lax', path: '/' }
  })
}

/** A single string parameter, or undefined when it is missing, repeated or too long. */
export function param(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_PARAM ? value : undefined
}

export function authorizeRequestFromQuery(query: Record<string, unknown>): AuthorizeRequest | null {
  const clientId = param(query.client_id)
  const redirectUri = param(query.redirect_uri)
  if (!clientId || !redirectUri) return null
  const maxAge = param(query.max_age)
  const parsedMaxAge = maxAge !== undefined && /^\d{1,9}$/.test(maxAge) ? Number(maxAge) : undefined
  const request: AuthorizeRequest = {
    clientId,
    redirectUri,
    responseType: param(query.response_type),
    scope: param(query.scope),
    state: param(query.state),
    nonce: param(query.nonce),
    codeChallenge: param(query.code_challenge),
    codeChallengeMethod: param(query.code_challenge_method),
    prompt: param(query.prompt),
    maxAge: parsedMaxAge
  }
  return Object.fromEntries(Object.entries(request).filter(([, v]) => v !== undefined)) as unknown as AuthorizeRequest
}

export function promptValues(request: AuthorizeRequest): string[] {
  return (request.prompt ?? '').split(' ').filter(Boolean)
}

export interface OAuthErrorInfo {
  status: number
  error: string
  description: string
  /** Whether the error may be sent to the client's redirect_uri (the API vouched for client and redirect_uri). */
  redirect: boolean
}

const OAUTH_ERRORS = new Set([
  'invalid_request', 'invalid_client', 'invalid_grant', 'unauthorized_client', 'unsupported_grant_type',
  'unsupported_response_type', 'invalid_scope', 'access_denied', 'login_required', 'invalid_token',
  'insufficient_scope', 'unsupported_token_type', 'invalid_redirect_uri'
])

/** Turns an API failure into an OAuth error. Anything the API did not mark as an OAuth error stays generic. */
export function oauthError(error: unknown): OAuthErrorInfo {
  if (error instanceof RpcFailure) {
    const body = error.upstreamBody ?? {}
    if (body.oauth === true && error.errorCode && OAUTH_ERRORS.has(error.errorCode)) {
      return { status: error.status, error: error.errorCode, description: error.message, redirect: body.redirect === true }
    }
    if (error.status === 404) return { status: 404, error: 'invalid_request', description: 'Single sign-on is not available', redirect: false }
    if (error.status === 503 || error.status === 429) return { status: error.status, error: 'temporarily_unavailable', description: 'Single sign-on is temporarily unavailable', redirect: true }
    if (error.status === 400) return { status: 400, error: 'invalid_request', description: 'The request is invalid', redirect: false }
  }
  return { status: 500, error: 'server_error', description: 'The server could not complete the request', redirect: true }
}

/** The client's redirect_uri with an error, its state and our issuer (RFC 6749 §4.1.2.1, RFC 9207). */
export function errorRedirect(redirectUri: string, info: Pick<OAuthErrorInfo, 'error' | 'description'>, state: string | undefined, issuer: string | undefined): string {
  const url = new URL(redirectUri)
  url.searchParams.set('error', info.error)
  url.searchParams.set('error_description', info.description)
  if (state) url.searchParams.set('state', state)
  if (issuer) url.searchParams.set('iss', issuer)
  return url.toString()
}

/** Errors that must not go back to the app are shown on this server. */
export function errorPagePath(reason: string): string {
  return `/sso-error?reason=${encodeURIComponent(reason)}`
}

function escapeAttribute(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/**
 * A page that moves the browser on with a meta refresh. Used where the browser arrived from another site: the session
 * cookie is SameSite=Strict, so it is only sent on the next, same-site navigation.
 */
export function continuePage(event: H3Event, target: string): string {
  setResponseHeader(event, 'content-type', 'text/html; charset=utf-8')
  setResponseHeader(event, 'cache-control', 'no-store')
  const href = escapeAttribute(target)
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex"><meta http-equiv="refresh" content="0;url=${href}"><title>Signing in</title></head><body><p>Continuing. <a href="${href}">Continue</a></p></body></html>`
}

/** Client credentials from HTTP Basic (client_secret_basic) or the form body (client_secret_post), never both. */
export function clientCredentials(event: H3Event, form: URLSearchParams): { clientId?: string, clientSecret?: string, basic: boolean } | null {
  const header = getRequestHeader(event, 'authorization')
  const bodyId = form.get('client_id') ?? undefined
  const bodySecret = form.get('client_secret') ?? undefined
  if (header?.toLowerCase().startsWith('basic ')) {
    if (bodySecret) return null
    let decoded: string
    try {
      decoded = Buffer.from(header.slice(6).trim(), 'base64').toString('utf8')
    } catch {
      return null
    }
    const separator = decoded.indexOf(':')
    if (separator < 0) return null
    try {
      // RFC 6749 §2.3.1: both parts are form-urlencoded before they are joined.
      const clientId = decodeURIComponent(decoded.slice(0, separator).replace(/\+/g, ' '))
      const clientSecret = decodeURIComponent(decoded.slice(separator + 1).replace(/\+/g, ' '))
      if (bodyId && bodyId !== clientId) return null
      return { clientId, clientSecret, basic: true }
    } catch {
      return null
    }
  }
  return { clientId: bodyId, clientSecret: bodySecret, basic: false }
}

/** Reads an application/x-www-form-urlencoded body; any other body is refused. */
export async function readForm(event: H3Event): Promise<URLSearchParams | null> {
  const type = (getRequestHeader(event, 'content-type') ?? '').toLowerCase()
  if (!type.startsWith('application/x-www-form-urlencoded')) return null
  const raw = await readRawBody(event, 'utf8')
  if ((raw?.length ?? 0) > 16 * 1024) return null
  const form = new URLSearchParams(raw ?? '')
  // A repeated parameter is an invalid request (RFC 6749 §3.2).
  const names = [...form.keys()]
  if (new Set(names).size !== names.length) return null
  return form
}

/** CORS for the endpoints apps call from a browser: any origin, no cookies (they authenticate with tokens or PKCE). */
export function allowCors(event: H3Event, methods: string): boolean {
  setResponseHeaders(event, {
    'access-control-allow-origin': '*',
    'access-control-allow-methods': `${methods}, OPTIONS`,
    'access-control-allow-headers': 'Authorization, Content-Type',
    'access-control-max-age': 600,
    'cross-origin-resource-policy': 'cross-origin'
  })
  if (event.method === 'OPTIONS') {
    setResponseStatus(event, 204)
    return true
  }
  return false
}

export function sendOAuthJson(event: H3Event, status: number, body: unknown) {
  setResponseStatus(event, status)
  setResponseHeaders(event, { 'cache-control': 'no-store', 'pragma': 'no-cache', 'content-type': 'application/json; charset=utf-8' })
  return body
}

interface Cached {
  value: Record<string, unknown>
  expires: number
}

const metadataCache = new Map<string, Cached>()
const CACHE_MS = 5 * 60_000

/** The provider metadata and JWKS change only with a redeploy: cached for five minutes. */
export async function cachedPublic(upstream: Upstream, path: '/api/v1/sso/metadata' | '/api/v1/sso/jwks', now = Date.now()): Promise<Record<string, unknown>> {
  const hit = metadataCache.get(path)
  if (hit && hit.expires > now) return hit.value
  const { body } = await upstream.request({ method: 'GET', path }, { trusted: true })
  const value = body as Record<string, unknown>
  metadataCache.set(path, { value, expires: now + CACHE_MS })
  return value
}

export function clearSsoCache(): void {
  metadataCache.clear()
}

export async function issuerOf(upstream: Upstream): Promise<string | undefined> {
  try {
    const issuer = (await cachedPublic(upstream, '/api/v1/sso/metadata')).issuer
    return typeof issuer === 'string' ? issuer : undefined
  } catch {
    return undefined
  }
}
