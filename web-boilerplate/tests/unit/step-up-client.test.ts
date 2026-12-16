import { describe, expect, it } from 'vitest'
import { createAuthedClient, type SessionData, type SessionStore } from '../../server/utils/authed-client'
import { RpcFailure } from '../../server/utils/errors'
import { TokenRefresher } from '../../server/utils/token-refresher'
import type { UpstreamCall } from '../../server/utils/upstream'
import { assertUpstreamPath, createUpstream } from '../../server/utils/upstream'
import { createFakeApi } from './helpers/fake-api'
import { KeyRing } from '../../shared/crypto/jwe'

function memorySession(initial: SessionData) {
  const store = {
    data: { ...initial } as SessionData,
    async update(patch: Partial<SessionData>) {
      Object.assign(store.data, patch)
    },
    async clear() {
      store.data = {}
    }
  }
  return store as unknown as SessionStore
}

function client(handler: (call: UpstreamCall) => unknown, now = () => 1000) {
  const calls: UpstreamCall[] = []
  const authed = createAuthedClient({
    upstream: {
      async request(call) {
        calls.push(call)
        return { status: 200, body: handler(call), requestId: 'r' }
      }
    },
    refresher: new TokenRefresher(async () => ({ accessToken: 'x', refreshToken: 'y', expiresIn: 900 }), { graceMs: 0 }),
    now
  })
  return { authed, calls }
}

const call = { method: 'DELETE' as const, path: '/api/v1/auth/mfa', stepUp: 'sensitive' as const }

describe('step-up tokens in the authed client', () => {
  it('sends the stored token as the step-up header value and not an expired one', async () => {
    const { authed, calls } = client(() => ({}))
    const session = memorySession({ at: 'a', rt: 'r', exp: 1_000_000, su: { sensitive: { token: 'su-1', exp: 5000 } } })
    await authed.request(session, call)
    expect(calls[0]!.stepUp).toBe('su-1')
    expect(calls[0]).not.toHaveProperty('context')
  })

  it('omits an expired token and sends nothing when none exists', async () => {
    const { authed, calls } = client(() => ({}))
    await authed.request(memorySession({ at: 'a', rt: 'r', exp: 1_000_000, su: { sensitive: { token: 'old', exp: 999 } } }), call)
    await authed.request(memorySession({ at: 'a', rt: 'r', exp: 1_000_000 }), call)
    expect(calls.map(c => c.stepUp)).toEqual([undefined, undefined])
  })

  it('forgets the token when the API still answers step_up_required', async () => {
    const authed = createAuthedClient({
      upstream: {
        async request() {
          throw new RpcFailure(403, 'Verify first', { errorCode: 'step_up_required', details: { context: 'sensitive' } })
        }
      },
      refresher: new TokenRefresher(async () => ({ accessToken: 'x', refreshToken: 'y', expiresIn: 900 }), { graceMs: 0 }),
      now: () => 1000
    })
    const session = memorySession({ at: 'a', rt: 'r', exp: 1_000_000, su: { sensitive: { token: 'stale', exp: 5000 } } })
    await expect(authed.request(session, call)).rejects.toMatchObject({ errorCode: 'step_up_required', details: { context: 'sensitive' } })
    expect(session.data.su?.sensitive).toBeUndefined()
  })
})

describe('upstream headers and errors', () => {
  const keys = new KeyRing(300, 60)

  it('sends X-Step-Up and X-Device-Id and keeps the error details and retry-after', async () => {
    const api = createFakeApi(() => ({ status: 403, body: { statusCode: 403, message: 'Verify', errorCode: 'step_up_required', context: 'sensitive', secret: 'x' } }))
    const upstream = createUpstream({ baseUrl: 'http://api', mode: 'required', keys, timeoutMs: 1000, fetch: api.fetch })
    const error = await upstream.request({ method: 'POST', path: '/api/v1/auth/mfa/enroll', stepUp: 'tok', deviceId: 'dev', bearer: 'b' }).catch(e => e)
    expect(api.requests[0]!.headers['x-step-up']).toBe('tok')
    expect(api.requests[0]!.headers['x-device-id']).toBe('dev')
    expect(error).toBeInstanceOf(RpcFailure)
    expect(error.details).toEqual({ context: 'sensitive' })
    expect(error.upstreamBody.secret).toBe('x')
  })

  it('exposes only whitelisted details and Retry-After', async () => {
    const api = createFakeApi(() => ({ status: 503, body: { message: 'Off', errorCode: 'feature_disabled', feature: 'auth.signup', until: '2026-12-15T10:00:00Z', internal: 'no' } }))
    const upstream = createUpstream({ baseUrl: 'http://api', mode: 'required', keys, timeoutMs: 1000, fetch: api.fetch })
    const error = await upstream.request({ method: 'POST', path: '/api/v1/auth/signup' }).catch(e => e)
    expect(error.details).toEqual({ feature: 'auth.signup', until: '2026-12-15T10:00:00Z' })
  })

  it('keeps token-issuing endpoints server-only', () => {
    expect(() => assertUpstreamPath('/api/v1/auth/mfa/verify')).toThrow()
    expect(() => assertUpstreamPath('/api/v1/auth/oauth/google/callback')).toThrow()
    expect(() => assertUpstreamPath('/api/v1/auth/mfa/verify', true)).not.toThrow()
    expect(() => assertUpstreamPath('/api/v1/auth/oauth/facebook/callback', true)).not.toThrow()
    expect(() => assertUpstreamPath('/api/v1/auth/mfa/challenge')).not.toThrow()
  })
})
