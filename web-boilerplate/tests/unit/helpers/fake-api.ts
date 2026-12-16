import { base64urlDecode, encryptJwe, type PublicJwk } from '../../../shared/crypto/jwe'

export interface RecordedRequest {
  url: string
  method: string
  headers: Record<string, string>
  body: unknown
  rawBody?: Uint8Array
}

export interface FakeReply {
  status?: number
  body?: unknown
  plain?: boolean
  ridOverride?: string
  kidOverride?: string
}

export type FakeHandler = (request: RecordedRequest) => FakeReply | Promise<FakeReply>

export function createFakeApi(handler: FakeHandler) {
  const requests: RecordedRequest[] = []

  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const headers = Object.fromEntries(new Headers(init?.headers).entries())
    const request: RecordedRequest = {
      url: String(input),
      method: init?.method ?? 'GET',
      headers,
      body: init?.body ? JSON.parse(typeof init.body === 'string' ? init.body : new TextDecoder().decode(init.body as Uint8Array)) : undefined,
      rawBody: init?.body ? (typeof init.body === 'string' ? new TextEncoder().encode(init.body) : new Uint8Array(init.body as Uint8Array)) : undefined
    }
    requests.push(request)
    const reply = await handler(request)
    const status = reply.status ?? 200
    if (reply.body === undefined) return new Response(null, { status })

    const keyHeader = headers['x-response-key']
    if (reply.plain || !keyHeader) {
      return new Response(JSON.stringify(reply.body), { status, headers: { 'content-type': 'application/json' } })
    }
    const jwk = JSON.parse(new TextDecoder().decode(base64urlDecode(keyHeader))) as PublicJwk & { kid: string }
    const compact = await encryptJwe(JSON.stringify(reply.body), jwk, {
      kid: reply.kidOverride ?? jwk.kid,
      rid: reply.ridOverride ?? headers['x-request-id']
    })
    return new Response(compact, { status, headers: { 'content-type': 'application/jose; charset=utf-8' } })
  }) as typeof fetch

  return { fetch: fetchImpl, requests }
}
