import { JweError, type KeyRing, encodeKeyHeader, openJwe } from '../../shared/crypto/jwe'
import { RpcFailure } from './errors'
import type { RequestSigner } from './signing'

export type EncryptionMode = 'off' | 'optional' | 'required'

export interface UpstreamConfig {
  baseUrl: string
  mode: EncryptionMode
  keys: KeyRing
  timeoutMs: number
  fetch?: typeof fetch
  now?: () => number
  maxBytes?: number
  signer?: RequestSigner
}

export interface UpstreamCall {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  path: string
  query?: Record<string, unknown>
  body?: unknown
  bearer?: string
  stepUp?: string
  deviceId?: string
  clientIp?: string
  /** The visitor's browser, so sessions, devices and request logs name it instead of this server. */
  userAgent?: string
  /** Location headers the proxy in front added (Cloudflare). The API trusts them on signed requests only. */
  edge?: Record<string, string>
  requestId?: string
}

export interface UpstreamResult {
  status: number
  body: unknown
  requestId: string
}

const PATH_PATTERN = /^\/api\/v1\/[a-z0-9-]+(\/[a-z0-9-]+)*$/
// A session id is URL-safe base64 (letters of both cases, digits, "-" and "_"), unlike every other path segment.
const SESSION_PATH = /^\/api\/v1\/(auth|users\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/sessions\/[A-Za-z0-9_-]{8,36}$/
const TOKEN_ENDPOINTS = new Set(['/api/v1/auth/login', '/api/v1/auth/refresh', '/api/v1/auth/logout', '/api/v1/auth/mfa/verify'])
const TOKEN_PATTERNS = [
  /^\/api\/v1\/auth\/oauth\/(google|facebook)\/callback$/,
  // Single sign-on protocol endpoints: only the /oauth2 server routes call them, never an RPC op.
  /^\/api\/v1\/sso\/(token|revoke|userinfo|end-session|authorize\/check)$/
]
const DETAIL_KEYS = ['context', 'feature', 'endsAt', 'until'] as const
const PLAINTEXT_ERROR_CODES = new Set(['response_key_required', 'invalid_response_key'])

export function assertUpstreamPath(path: string, trusted = false): void {
  if (!PATH_PATTERN.test(path) && !SESSION_PATH.test(path)) throw new RpcFailure(400, 'Invalid upstream path', { errorCode: 'path_not_allowed' })
  if (!trusted && (TOKEN_ENDPOINTS.has(path) || TOKEN_PATTERNS.some(pattern => pattern.test(path)))) throw new RpcFailure(403, 'Endpoint not reachable', { errorCode: 'path_not_allowed' })
}

function buildQuery(query: Record<string, unknown> | undefined): string {
  if (!query) return ''
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === '') continue
    params.set(key, String(value))
  }
  const text = params.toString()
  return text ? `?${text}` : ''
}

/** The system console reports which setting is wrong and why (400 config_invalid); only short strings pass. */
function violationsFrom(value: unknown): { key: string, message: string }[] {
  if (!Array.isArray(value)) return []
  const list: { key: string, message: string }[] = []
  for (const entry of value.slice(0, 100)) {
    const { key, message } = (typeof entry === 'object' && entry !== null ? entry : {}) as Record<string, unknown>
    if (typeof key === 'string' && key.length > 0 && key.length <= 100 && typeof message === 'string') list.push({ key, message: message.slice(0, 300) })
  }
  return list
}

function failureDetails(body: Record<string, unknown>, retryAfter: string | null): Record<string, unknown> | undefined {
  const details: Record<string, unknown> = {}
  for (const key of DETAIL_KEYS) {
    const value = body[key]
    if (typeof value === 'string' && value.length <= 300) details[key] = value
  }
  const violations = violationsFrom(body.violations)
  if (violations.length > 0) details.violations = violations
  const seconds = Number(retryAfter)
  if (retryAfter && Number.isFinite(seconds) && seconds >= 0) details.retryAfter = Math.floor(seconds)
  return Object.keys(details).length > 0 ? details : undefined
}

function protocolError(code: string, message: string, requestId: string): RpcFailure {
  return new RpcFailure(502, message, { errorCode: code, requestId })
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

export interface Upstream {
  request: (call: UpstreamCall, options?: { trusted?: boolean }) => Promise<UpstreamResult>
}

export function createUpstream(config: UpstreamConfig): Upstream {
  const doFetch = config.fetch ?? globalThis.fetch
  const maxBytes = config.maxBytes ?? 8 * 1024 * 1024

  async function request(call: UpstreamCall, options: { trusted?: boolean } = {}): Promise<UpstreamResult> {
    assertUpstreamPath(call.path, options.trusted)
    const requestId = call.requestId ?? globalThis.crypto.randomUUID()
    const headers: Record<string, string> = {
      'accept': 'application/json, application/jose',
      'x-request-id': requestId
    }
    if (config.mode !== 'off') {
      headers['x-response-key'] = encodeKeyHeader((await config.keys.getCurrent()).publicJwk)
    }
    if (call.bearer) headers.authorization = `Bearer ${call.bearer}`
    if (call.stepUp) headers['x-step-up'] = call.stepUp
    if (call.deviceId) headers['x-device-id'] = call.deviceId
    if (call.clientIp) headers['x-forwarded-for'] = call.clientIp
    if (call.userAgent) headers['user-agent'] = call.userAgent
    Object.assign(headers, call.edge)
    let body: Uint8Array<ArrayBuffer> | undefined
    if (call.body !== undefined) {
      headers['content-type'] = 'application/json'
      body = new TextEncoder().encode(JSON.stringify(call.body))
    }
    const target = `${call.path}${buildQuery(call.query)}`
    if (config.signer) {
      Object.assign(headers, await config.signer.sign({
        method: call.method,
        target,
        requestId,
        responseKey: headers['x-response-key'],
        body
      }))
    }

    let response: Response
    try {
      response = await doFetch(`${config.baseUrl}${target}`, {
        method: call.method,
        headers,
        body,
        redirect: 'manual',
        signal: AbortSignal.timeout(config.timeoutMs)
      })
    } catch {
      throw new RpcFailure(502, 'The API is unreachable. Try again shortly.', { errorCode: 'upstream_unreachable', requestId })
    }

    const declared = Number(response.headers.get('content-length') ?? 0)
    if (declared > maxBytes) throw protocolError('upstream_too_large', 'The API response is too large', requestId)
    const text = await response.text()
    if (text.length > maxBytes) throw protocolError('upstream_too_large', 'The API response is too large', requestId)

    let payload: unknown
    let contentType: string | undefined
    if (text === '') {
      payload = undefined
      if (response.status >= 500) {
        throw new RpcFailure(502, 'The API could not produce a response.', { errorCode: 'upstream_error', requestId })
      }
    } else if ((response.headers.get('content-type') ?? '').toLowerCase().startsWith('application/jose')) {
      try {
        const opened = await openJwe(text.trim(), {
          resolveKey: kid => config.keys.resolve(kid),
          expectedRid: requestId,
          now: config.now?.()
        })
        contentType = opened.header.cty
        payload = parseJson(opened.plaintext)
      } catch (error) {
        const reason = error instanceof JweError ? error.code : 'error'
        throw protocolError('upstream_decryption_failed', `The API response failed verification (${reason})`, requestId)
      }
      if (contentType !== undefined && contentType !== 'json') {
        throw protocolError('upstream_unexpected_content', 'The API returned an unexpected content type', requestId)
      }
    } else {
      payload = parseJson(text)
      const errorCode = (payload as { errorCode?: string } | undefined)?.errorCode
      const exempt = response.status === 400 && typeof errorCode === 'string' && PLAINTEXT_ERROR_CODES.has(errorCode)
      if (config.mode === 'required' && response.status === 500) {
        throw new RpcFailure(502, 'The API could not produce a response.', { errorCode: 'upstream_error', requestId })
      }
      if (config.mode === 'required' && !exempt) {
        throw protocolError('upstream_unencrypted', 'The API answered without the required encryption', requestId)
      }
    }

    if (response.status >= 300) {
      const error = (typeof payload === 'object' && payload !== null ? payload : {}) as Record<string, unknown> & { message?: string | string[], errorCode?: string }
      throw new RpcFailure(response.status, error.message ?? 'Request failed', {
        errorCode: typeof error.errorCode === 'string' ? error.errorCode : undefined,
        requestId,
        details: failureDetails(error, response.headers.get('retry-after')),
        upstreamBody: error
      })
    }
    return { status: response.status, body: payload, requestId }
  }

  return { request }
}
