import { describe, expect, it, vi } from 'vitest'
import { createAuthedClient, type SessionData, type SessionStore } from '../../server/utils/authed-client'
import { RpcFailure } from '../../server/utils/errors'
import { TokenRefresher, type TokenPair } from '../../server/utils/token-refresher'
import type { Upstream, UpstreamCall } from '../../server/utils/upstream'

function memorySession(initial: SessionData): SessionStore & { cleared: boolean } {
  const store = {
    data: { ...initial } as SessionData,
    cleared: false,
    async update(patch: Partial<SessionData>) {
      Object.assign(store.data, patch)
    },
    async clear() {
      store.data = {}
      store.cleared = true
    }
  }
  return store as unknown as SessionStore & { cleared: boolean }
}

function world(options: { validAccess: Set<string>, refreshImpl?: (token: string) => Promise<TokenPair>, now?: () => number }) {
  const calls: UpstreamCall[] = []
  const upstream: Upstream = {
    async request(call) {
      calls.push(call)
      if (!call.bearer || !options.validAccess.has(call.bearer)) throw new RpcFailure(401, 'Unauthorized')
      return { status: 200, body: { ok: true, token: call.bearer }, requestId: 'r' }
    }
  }
  let generation = 0
  const refreshImpl = vi.fn(options.refreshImpl ?? (async () => {
    generation += 1
    const pair = { accessToken: `at-${generation}`, refreshToken: `rt-${generation}`, expiresIn: 900 }
    options.validAccess.add(pair.accessToken)
    return pair
  }))
  const refresher = new TokenRefresher(refreshImpl, { graceMs: 20_000 })
  const client = createAuthedClient({ upstream, refresher, now: options.now })
  return { calls, client, refreshImpl }
}

async function unused(): Promise<TokenPair> {
  throw new Error('unused')
}

const call = { method: 'GET' as const, path: '/api/v1/users' }

describe('authed client', () => {
  it('uses the stored access token while it is valid', async () => {
    const { client, calls, refreshImpl } = world({ validAccess: new Set(['at-0']), now: () => 1000 })
    const session = memorySession({ at: 'at-0', rt: 'rt-0', exp: 1000 + 600_000 })
    const body = await client.request<{ token: string }>(session, call, { clientIp: '10.0.0.1', userAgent: 'Edge', deviceId: 'device-1' })
    expect(body.token).toBe('at-0')
    expect(calls[0]).toMatchObject({ clientIp: '10.0.0.1', userAgent: 'Edge', deviceId: 'device-1' })
    expect(refreshImpl).not.toHaveBeenCalled()
  })

  it('rejects when there is no session', async () => {
    const { client } = world({ validAccess: new Set() })
    await expect(client.request(memorySession({}), call)).rejects.toMatchObject({ status: 401, errorCode: 'unauthenticated' })
  })

  it('refreshes before the call when the access token is about to expire', async () => {
    const { client, calls, refreshImpl } = world({ validAccess: new Set(['at-0']), now: () => 1_000_000 })
    const session = memorySession({ at: 'at-0', rt: 'rt-0', exp: 1_000_000 + 5_000 })
    const body = await client.request<{ token: string }>(session, call)
    expect(refreshImpl).toHaveBeenCalledTimes(1)
    expect(body.token).toBe('at-1')
    expect(calls).toHaveLength(1)
    expect(session.data).toMatchObject({ at: 'at-1', rt: 'rt-1' })
    expect(session.data.exp).toBe(1_000_000 + 900_000)
  })

  it.each(['mfa_invalid', 'otp_expired', 'passkey_invalid'])('passes a refused answer on (%s): no second try, no new tokens, still signed in', async (errorCode) => {
    const request = vi.fn(async () => {
      throw new RpcFailure(401, 'Invalid or expired code', { errorCode })
    })
    const refresh = vi.fn(unused)
    const client = createAuthedClient({ upstream: { request } as unknown as Upstream, refresher: new TokenRefresher(refresh, { graceMs: 20_000 }), now: () => 1000 })
    const session = memorySession({ at: 'at-0', rt: 'rt-0', exp: 1000 + 600_000 })
    await expect(client.request(session, call)).rejects.toMatchObject({ status: 401, errorCode })
    expect(request).toHaveBeenCalledTimes(1)
    expect(refresh).not.toHaveBeenCalled()
    expect(session.cleared).toBe(false)
  })

  it('refreshes once on a 401 and retries the call', async () => {
    const { client, calls, refreshImpl } = world({ validAccess: new Set() })
    const session = memorySession({ at: 'revoked', rt: 'rt-0', exp: Date.now() + 600_000 })
    const body = await client.request<{ token: string }>(session, call)
    expect(refreshImpl).toHaveBeenCalledTimes(1)
    expect(body.token).toBe('at-1')
    expect(calls.map(c => c.bearer)).toEqual(['revoked', 'at-1'])
    expect(session.data.rt).toBe('rt-1')
  })

  it('rotates the refresh token once when many requests fail together', async () => {
    const { client, refreshImpl } = world({ validAccess: new Set() })
    const session = memorySession({ at: 'revoked', rt: 'rt-0', exp: Date.now() + 600_000 })
    const results = await Promise.all(Array.from({ length: 12 }, () => client.request<{ token: string }>(session, call)))
    expect(refreshImpl).toHaveBeenCalledTimes(1)
    expect(refreshImpl).toHaveBeenCalledWith('rt-0')
    expect(new Set(results.map(r => r.token))).toEqual(new Set(['at-1']))
  })

  it('does not rotate again for requests from separate sessions that still carry the old token', async () => {
    const { client, refreshImpl } = world({ validAccess: new Set() })
    const exp = Date.now() + 600_000
    const a = memorySession({ at: 'revoked', rt: 'rt-0', exp })
    const b = memorySession({ at: 'revoked', rt: 'rt-0', exp })
    await client.request(a, call)
    await client.request(b, call)
    expect(refreshImpl).toHaveBeenCalledTimes(1)
    expect(b.data.rt).toBe('rt-1')
  })

  it('clears the session when the refresh token is rejected', async () => {
    const { client } = world({
      validAccess: new Set(),
      refreshImpl: async () => {
        throw new RpcFailure(401, 'Invalid refresh token')
      }
    })
    const session = memorySession({ at: 'revoked', rt: 'rt-0', exp: Date.now() + 600_000 })
    await expect(client.request(session, call)).rejects.toMatchObject({ status: 401, errorCode: 'session_expired' })
    expect(session.cleared).toBe(true)
    expect(session.data).toEqual({})
  })

  it('keeps the session when the API is unreachable during a refresh', async () => {
    const { client } = world({
      validAccess: new Set(),
      refreshImpl: async () => {
        throw new RpcFailure(502, 'unreachable', { errorCode: 'upstream_unreachable' })
      }
    })
    const session = memorySession({ at: 'revoked', rt: 'rt-0', exp: Date.now() + 600_000 })
    await expect(client.request(session, call)).rejects.toMatchObject({ status: 502 })
    expect(session.cleared).toBe(false)
    expect(session.data.rt).toBe('rt-0')
  })

  it('gives up after a single retry when the new token is also refused', async () => {
    const { client, calls, refreshImpl } = world({
      validAccess: new Set(),
      refreshImpl: async () => ({ accessToken: 'still-bad', refreshToken: 'rt-1', expiresIn: 900 })
    })
    const session = memorySession({ at: 'revoked', rt: 'rt-0', exp: Date.now() + 600_000 })
    await expect(client.request(session, call)).rejects.toMatchObject({ errorCode: 'session_expired' })
    expect(calls).toHaveLength(2)
    expect(refreshImpl).toHaveBeenCalledTimes(1)
    expect(session.cleared).toBe(true)
  })

  it('passes other API errors through untouched', async () => {
    const upstream: Upstream = {
      async request() {
        throw new RpcFailure(409, 'conflict', { errorCode: 'conflict' })
      }
    }
    const client = createAuthedClient({ upstream, refresher: new TokenRefresher(unused, { graceMs: 0 }) })
    const session = memorySession({ at: 'at-0', rt: 'rt-0', exp: Date.now() + 600_000 })
    await expect(client.request(session, call)).rejects.toMatchObject({ status: 409 })
    expect(session.cleared).toBe(false)
  })
})
