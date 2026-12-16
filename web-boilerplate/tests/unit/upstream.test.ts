import { describe, expect, it } from 'vitest'
import { KeyRing, base64urlDecode, encryptJwe } from '../../shared/crypto/jwe'
import { RpcFailure } from '../../server/utils/errors'
import { assertUpstreamPath, createUpstream, type EncryptionMode } from '../../server/utils/upstream'
import { createFakeApi, type FakeHandler } from './helpers/fake-api'

function setup(handler: FakeHandler, mode: EncryptionMode = 'required') {
  const api = createFakeApi(handler)
  const keys = new KeyRing(300, 60)
  const upstream = createUpstream({ baseUrl: 'http://api.test', mode, keys, timeoutMs: 1000, fetch: api.fetch })
  return { api, keys, upstream }
}

const get = { method: 'GET' as const, path: '/api/v1/users' }

async function failure(promise: Promise<unknown>): Promise<RpcFailure> {
  try {
    await promise
  } catch (error) {
    expect(error).toBeInstanceOf(RpcFailure)
    return error as RpcFailure
  }
  throw new Error('expected a failure')
}

describe('upstream client', () => {
  it('sends the response key, a request id, the bearer and the forwarded IP', async () => {
    const { api, keys, upstream } = setup(() => ({ body: { items: [] } }))
    const result = await upstream.request({ ...get, bearer: 'token-1', clientIp: '203.0.113.9', query: { page: 2, search: 'a b', empty: '', none: undefined } })

    const sent = api.requests[0]!
    expect(sent.url).toBe('http://api.test/api/v1/users?page=2&search=a+b')
    expect(sent.headers.authorization).toBe('Bearer token-1')
    expect(sent.headers['x-forwarded-for']).toBe('203.0.113.9')
    expect(sent.headers['x-request-id']).toBe(result.requestId)
    expect(sent.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/)
    const jwk = JSON.parse(new TextDecoder().decode(base64urlDecode(sent.headers['x-response-key']!)))
    expect(jwk.kid).toBe((await keys.getCurrent()).kid)
    expect(jwk.d).toBeUndefined()
    expect(result.body).toEqual({ items: [] })
  })

  it('serialises JSON bodies', async () => {
    const { api, upstream } = setup(() => ({ status: 201, body: { id: '1' } }))
    const result = await upstream.request({ method: 'POST', path: '/api/v1/users', body: { email: 'a@b.c' } })
    expect(api.requests[0]!.headers['content-type']).toBe('application/json')
    expect(api.requests[0]!.body).toEqual({ email: 'a@b.c' })
    expect(result.status).toBe(201)
  })

  it('returns an empty body for 204 responses', async () => {
    const { upstream } = setup(() => ({ status: 204 }))
    const result = await upstream.request({ method: 'DELETE', path: '/api/v1/users/abc' })
    expect(result.body).toBeUndefined()
  })

  it('sends a JWK with exactly kty, crv, x, y and kid, coordinates of 43 characters', async () => {
    const { api, upstream } = setup(() => ({ body: {} }))
    await upstream.request(get)
    const jwk = JSON.parse(new TextDecoder().decode(base64urlDecode(api.requests[0]!.headers['x-response-key']!)))
    expect(Object.keys(jwk).sort()).toEqual(['crv', 'kid', 'kty', 'x', 'y'])
    expect(jwk.x).toHaveLength(43)
    expect(jwk.y).toHaveLength(43)
  })

  it('rejects an encrypted body that is not JSON', async () => {
    const keys = new KeyRing(300, 60)
    const upstream = createUpstream({
      baseUrl: 'http://api.test', mode: 'required', keys, timeoutMs: 1000,
      fetch: (async (_url: string, init?: RequestInit) => {
        const headers = Object.fromEntries(new Headers(init?.headers).entries())
        const jwk = JSON.parse(new TextDecoder().decode(base64urlDecode(headers['x-response-key']!)))
        const compact = await encryptJwe('<html></html>', jwk, { kid: jwk.kid, rid: headers['x-request-id'], cty: 'text/html' })
        return new Response(compact, { headers: { 'content-type': 'application/jose' } })
      }) as typeof fetch
    })
    expect((await failure(upstream.request(get))).errorCode).toBe('upstream_unexpected_content')
  })

  it('does not send the key when encryption is off', async () => {
    const { api, upstream } = setup(() => ({ body: { ok: true } }), 'off')
    await upstream.request(get)
    expect(api.requests[0]!.headers['x-response-key']).toBeUndefined()
  })

  describe('modes', () => {
    it('required: rejects a plain JSON response (downgrade)', async () => {
      const { upstream } = setup(() => ({ body: { items: [] }, plain: true }))
      expect((await failure(upstream.request(get))).errorCode).toBe('upstream_unencrypted')
    })

    it('required: treats a bodiless or plain 500 as an upstream error, not a downgrade', async () => {
      const bodiless = setup(() => ({ status: 500 }))
      const empty = await failure(bodiless.upstream.request(get))
      expect(empty).toMatchObject({ status: 502, errorCode: 'upstream_error' })
      const plain = setup(() => ({ status: 500, body: { statusCode: 500, message: 'Internal server error' }, plain: true }))
      expect(await failure(plain.upstream.request(get))).toMatchObject({ status: 502, errorCode: 'upstream_error' })
    })

    it('required: rejects a plain error that is not one of the two contract errors', async () => {
      const { upstream } = setup(() => ({ status: 503, body: { message: 'boom' }, plain: true }))
      expect((await failure(upstream.request(get))).errorCode).toBe('upstream_unencrypted')
      const other = setup(() => ({ status: 401, body: { errorCode: 'response_key_required' }, plain: true }))
      expect((await failure(other.upstream.request(get))).errorCode).toBe('upstream_unencrypted')
    })

    it('required: accepts the two plaintext 400 errors', async () => {
      for (const errorCode of ['response_key_required', 'invalid_response_key']) {
        const { upstream } = setup(() => ({ status: 400, body: { statusCode: 400, message: 'bad key', errorCode }, plain: true }))
        const error = await failure(upstream.request(get))
        expect(error.status).toBe(400)
        expect(error.errorCode).toBe(errorCode)
      }
    })

    it('optional and off: accept plain responses', async () => {
      for (const mode of ['optional', 'off'] as const) {
        const { upstream } = setup(() => ({ body: { items: [1] }, plain: true }), mode)
        expect((await upstream.request(get)).body).toEqual({ items: [1] })
      }
    })
  })

  describe('response verification', () => {
    it('rejects a response bound to another request id', async () => {
      const { upstream } = setup(() => ({ body: {}, ridOverride: 'someone-elses-request' }))
      expect((await failure(upstream.request(get))).errorCode).toBe('upstream_decryption_failed')
    })

    it('rejects a response encrypted under an unknown kid', async () => {
      const { upstream } = setup(() => ({ body: {}, kidOverride: 'unknown-kid-123456' }))
      expect((await failure(upstream.request(get))).errorCode).toBe('upstream_decryption_failed')
    })

    it('accepts a response for the previous key after rotation', async () => {
      let now = 0
      const api = createFakeApi(async () => {
        now += 301_000
        await keys.getCurrent()
        return { body: { ok: true } }
      })
      const keys = new KeyRing(300, 60, () => now)
      const upstream = createUpstream({ baseUrl: 'http://api.test', mode: 'required', keys, timeoutMs: 1000, fetch: api.fetch, now: () => Date.now() })
      await expect(upstream.request(get)).resolves.toMatchObject({ body: { ok: true } })
    })

    it('rejects garbage with the jose content type', async () => {
      const upstream = createUpstream({
        baseUrl: 'http://api.test',
        mode: 'required',
        keys: new KeyRing(300, 60),
        timeoutMs: 1000,
        fetch: (async () => new Response('not-a-jwe', { headers: { 'content-type': 'application/jose' } })) as typeof fetch
      })
      expect((await failure(upstream.request(get))).errorCode).toBe('upstream_decryption_failed')
    })
  })

  describe('errors', () => {
    it('maps API error bodies to failures with message, code and request id', async () => {
      const { upstream } = setup(() => ({ status: 409, body: { statusCode: 409, message: 'version conflict', errorCode: 'conflict' } }))
      const error = await failure(upstream.request(get))
      expect(error.status).toBe(409)
      expect(error.messages).toBe('version conflict')
      expect(error.errorCode).toBe('conflict')
      expect(error.requestId).toMatch(/^[0-9a-f-]{36}$/)
    })

    it('keeps validation message arrays', async () => {
      const { upstream } = setup(() => ({ status: 400, body: { statusCode: 400, message: ['email: invalid', 'password: too short'] } }))
      expect((await failure(upstream.request(get))).messages).toEqual(['email: invalid', 'password: too short'])
    })

    it('reports an unreachable API without leaking the URL', async () => {
      const upstream = createUpstream({
        baseUrl: 'http://api.test',
        mode: 'required',
        keys: new KeyRing(300, 60),
        timeoutMs: 1000,
        fetch: (async () => {
          throw new TypeError('connect ECONNREFUSED http://api.test')
        }) as typeof fetch
      })
      const error = await failure(upstream.request(get))
      expect(error.status).toBe(502)
      expect(error.errorCode).toBe('upstream_unreachable')
      expect(error.message).not.toContain('api.test')
    })

    it('rejects oversized responses', async () => {
      const upstream = createUpstream({
        baseUrl: 'http://api.test',
        mode: 'off',
        keys: new KeyRing(300, 60),
        timeoutMs: 1000,
        maxBytes: 10,
        fetch: (async () => new Response('x'.repeat(100), { headers: { 'content-type': 'application/json' } })) as typeof fetch
      })
      expect((await failure(upstream.request(get))).errorCode).toBe('upstream_too_large')
    })
  })
})

describe('upstream path allow-list', () => {
  it('accepts business endpoints under /api/v1', () => {
    for (const path of ['/api/v1/users', '/api/v1/users/0b1c2d3e-0000-4000-8000-000000000000/roles', '/api/v1/audit-logs/summary', '/api/v1/auth/me']) {
      expect(() => assertUpstreamPath(path)).not.toThrow()
    }
  })

  it('accepts a session id, which may hold capitals and underscores, only in the sessions paths', () => {
    const user = '0b1c2d3e-0000-4000-8000-000000000000'
    for (const path of ['/api/v1/auth/sessions/Ab3_-xYz9QwErTyU', `/api/v1/users/${user}/sessions/Ab3_-xYz9QwErTyU`, '/api/v1/auth/sessions/heartbeat']) {
      expect(() => assertUpstreamPath(path), path).not.toThrow()
    }
    for (const path of [
      '/api/v1/auth/sessions/Ab3_-xYz9QwErTyU/x', '/api/v1/auth/sessions/Ab3_-x', '/api/v1/auth/devices/Ab3_-xYz9QwErTyU', '/api/v1/auth/sessions/Ab3.-xYz9QwErTyU',
      `/api/v1/users/${user}/other/Ab3_-xYz9QwErTyU`, '/api/v1/users/NOTAUUID/sessions/Ab3_-xYz9QwErTyU', '/api/v1/auth/sessions/..%2fAb3_-xYz9Qw'
    ]) {
      expect(() => assertUpstreamPath(path), path).toThrow(RpcFailure)
    }
  })

  it('rejects everything else', () => {
    for (const path of [
      '/api/metrics', '/api/health', '/docs/openapi.json', '/', '/api/v1', '/api/v1/', '/api/v2/users',
      '/api/v1/../metrics', '/api/v1/users/..%2fmetrics', '/api/v1//users', '/api/v1/users?x=1', '/api/v1/users#x',
      '/api/v1/Users', '/api/v1/users/%2e%2e', '/api/v1\\users', 'http://evil.example/api/v1/users', '/api/v1/users/ ', '/api/v1/users\n'
    ]) {
      expect(() => assertUpstreamPath(path), path).toThrow(RpcFailure)
    }
  })

  it('keeps the token endpoints away from untrusted callers', () => {
    for (const path of ['/api/v1/auth/login', '/api/v1/auth/refresh', '/api/v1/auth/logout']) {
      expect(() => assertUpstreamPath(path)).toThrow(RpcFailure)
      expect(() => assertUpstreamPath(path, true)).not.toThrow()
    }
  })

  it('applies to every request before anything is sent', async () => {
    const { api, upstream } = setup(() => ({ body: {} }))
    await expect(upstream.request({ method: 'GET', path: '/api/metrics' })).rejects.toBeInstanceOf(RpcFailure)
    await expect(upstream.request({ method: 'POST', path: '/api/v1/auth/login', body: {} })).rejects.toBeInstanceOf(RpcFailure)
    expect(api.requests).toHaveLength(0)
  })
})
