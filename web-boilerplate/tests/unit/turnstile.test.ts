import { describe, expect, it } from 'vitest'
import { TURNSTILE_VERIFY_URL, verifyTurnstile } from '../../server/utils/turnstile'
import { handlers } from '../../server/rpc/registry'
import { createHumanCheck } from '../../server/utils/human'
import type { OpContext } from '../../server/rpc/context'
import { RpcFailure } from '../../server/utils/errors'

interface Seen { url: string, init: RequestInit }

function fetchReturning(body: unknown, init: ResponseInit = {}) {
  const seen: Seen[] = []
  const impl = (async (url: string, options: RequestInit) => {
    seen.push({ url, init: options })
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status: 200, ...init })
  }) as unknown as typeof fetch
  return { impl, seen }
}

const base = { secret: 'secret-1', token: 'token-1', remoteIp: '203.0.113.5' }

describe('Turnstile verifier', () => {
  it('posts secret, response and remoteip to siteverify and accepts success', async () => {
    const { impl, seen } = fetchReturning({ success: true, hostname: 'console.example.com', action: 'login' })
    await expect(verifyTurnstile({ ...base, fetch: impl })).resolves.toEqual({ ok: true })
    expect(seen).toHaveLength(1)
    expect(seen[0]!.url).toBe(TURNSTILE_VERIFY_URL)
    expect(seen[0]!.init.method).toBe('POST')
    const form = seen[0]!.init.body as URLSearchParams
    expect(form.get('secret')).toBe('secret-1')
    expect(form.get('response')).toBe('token-1')
    expect(form.get('remoteip')).toBe('203.0.113.5')
    expect(seen[0]!.init.signal).toBeInstanceOf(AbortSignal)
  })

  it('omits remoteip when unknown', async () => {
    const { impl, seen } = fetchReturning({ success: true })
    await verifyTurnstile({ secret: 's', token: 't', fetch: impl })
    expect((seen[0]!.init.body as URLSearchParams).has('remoteip')).toBe(false)
  })

  it('fails closed without a token and never calls Cloudflare', async () => {
    const { impl, seen } = fetchReturning({ success: true })
    await expect(verifyTurnstile({ ...base, token: undefined, fetch: impl })).resolves.toEqual({ ok: false, reason: 'missing_token' })
    await expect(verifyTurnstile({ ...base, token: '', fetch: impl })).resolves.toEqual({ ok: false, reason: 'missing_token' })
    await expect(verifyTurnstile({ ...base, token: 'x'.repeat(2049), fetch: impl })).resolves.toEqual({ ok: false, reason: 'missing_token' })
    expect(seen).toHaveLength(0)
  })

  it('fails closed when Cloudflare says success is false', async () => {
    const { impl } = fetchReturning({ 'success': false, 'error-codes': ['invalid-input-response'] })
    await expect(verifyTurnstile({ ...base, fetch: impl })).resolves.toEqual({ ok: false, reason: 'rejected' })
  })

  it('treats anything other than success: true as a failure', async () => {
    for (const body of [{ success: 'true' }, { success: 1 }, {}, [], null, 'nope']) {
      const { impl } = fetchReturning(body)
      expect((await verifyTurnstile({ ...base, fetch: impl })).ok, JSON.stringify(body)).toBe(false)
    }
  })

  it('fails closed on a non-2xx answer and on invalid JSON', async () => {
    await expect(verifyTurnstile({ ...base, fetch: fetchReturning({ success: true }, { status: 500 }).impl })).resolves.toEqual({ ok: false, reason: 'bad_response' })
    await expect(verifyTurnstile({ ...base, fetch: fetchReturning('<html>', { status: 200 }).impl })).resolves.toEqual({ ok: false, reason: 'bad_response' })
  })

  it('fails closed on a network error', async () => {
    const impl = (async () => {
      throw new TypeError('fetch failed')
    }) as unknown as typeof fetch
    await expect(verifyTurnstile({ ...base, fetch: impl })).resolves.toEqual({ ok: false, reason: 'unreachable' })
  })

  it('fails closed on timeout', async () => {
    const impl = ((_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
      init.signal!.addEventListener('abort', () => reject(init.signal!.reason))
    })) as unknown as typeof fetch
    const started = Date.now()
    await expect(verifyTurnstile({ ...base, fetch: impl, timeoutMs: 30 })).resolves.toEqual({ ok: false, reason: 'unreachable' })
    expect(Date.now() - started).toBeLessThan(2000)
  })

  it('defaults to a 5 second timeout', async () => {
    const { impl, seen } = fetchReturning({ success: true })
    await verifyTurnstile({ ...base, fetch: impl })
    const signal = seen[0]!.init.signal as AbortSignal
    expect(signal.aborted).toBe(false)
  })

  it('rejects a hostname mismatch when a hostname is configured', async () => {
    const { impl } = fetchReturning({ success: true, hostname: 'evil.example.net' })
    await expect(verifyTurnstile({ ...base, fetch: impl, expectedHostname: 'console.example.com' })).resolves.toEqual({ ok: false, reason: 'hostname_mismatch' })
    const missing = fetchReturning({ success: true })
    await expect(verifyTurnstile({ ...base, fetch: missing.impl, expectedHostname: 'console.example.com' })).resolves.toEqual({ ok: false, reason: 'hostname_mismatch' })
  })

  it('accepts a matching hostname and ignores it when not configured', async () => {
    const { impl } = fetchReturning({ success: true, hostname: 'console.example.com' })
    await expect(verifyTurnstile({ ...base, fetch: impl, expectedHostname: 'console.example.com' })).resolves.toEqual({ ok: true })
    await expect(verifyTurnstile({ ...base, fetch: fetchReturning({ success: true, hostname: 'anything' }).impl })).resolves.toEqual({ ok: true })
  })

  it('rejects an action mismatch when an action is configured', async () => {
    const { impl } = fetchReturning({ success: true, action: 'signup' })
    await expect(verifyTurnstile({ ...base, fetch: impl, expectedAction: 'login' })).resolves.toEqual({ ok: false, reason: 'action_mismatch' })
    await expect(verifyTurnstile({ ...base, fetch: fetchReturning({ success: true, action: 'login' }).impl, expectedAction: 'login' })).resolves.toEqual({ ok: true })
  })
})

describe('auth.login with Turnstile', () => {
  function context(options: { turnstile?: OpContext['env']['turnstile'], siteverify?: unknown }) {
    const upstreamCalls: { path: string, body?: unknown }[] = []
    const siteverify = fetchReturning(options.siteverify ?? { success: true })
    const ctx = {
      event: {},
      env: { turnstile: options.turnstile },
      clientIp: '198.51.100.7',
      runtime: {
        turnstileFetch: siteverify.impl,
        loginLimiter: { consume: () => ({ allowed: true, retryAfterSeconds: 0 }) },
        upstream: {
          request: async (call: { path: string, body?: unknown }) => {
            upstreamCalls.push(call)
            return { status: 200, body: { accessToken: 'a', refreshToken: 'r', expiresIn: 900 }, requestId: 'x' }
          }
        }
      },
      session: { data: {}, async update() {}, async clear() {} },
      now: () => 0,
      deviceId: () => 'device',
      api: async () => ({ id: 'me' })
    } as unknown as OpContext
    ctx.human = createHumanCheck(ctx.env, ctx.runtime, ctx.clientIp)
    return { ctx, upstreamCalls, siteverify }
  }

  const turnstile = { siteKey: 'site', secretKey: 'secret' }
  const input = { email: 'a@b.co', password: 'pw' }

  it('verifies before calling the API, forwards the client IP and strips the token', async () => {
    const { ctx, upstreamCalls, siteverify } = context({ turnstile })
    await handlers['auth.login'](ctx, { ...input, turnstileToken: 'tok' })
    expect(siteverify.seen).toHaveLength(1)
    const form = siteverify.seen[0]!.init.body as URLSearchParams
    expect(form.get('response')).toBe('tok')
    expect(form.get('remoteip')).toBe('198.51.100.7')
    expect(upstreamCalls[0]!.path).toBe('/api/v1/auth/login')
    expect(upstreamCalls[0]!.body).toEqual(input)
  })

  it('never reaches the API when verification fails or the token is missing', async () => {
    const failing = context({ turnstile, siteverify: { success: false } })
    await expect(handlers['auth.login'](failing.ctx, { ...input, turnstileToken: 'tok' })).rejects.toMatchObject({ status: 403, errorCode: 'turnstile_failed' })
    expect(failing.upstreamCalls).toHaveLength(0)

    const missing = context({ turnstile })
    const error = await handlers['auth.login'](missing.ctx, input).catch(e => e)
    expect(error).toBeInstanceOf(RpcFailure)
    expect(error.errorCode).toBe('turnstile_failed')
    expect(missing.upstreamCalls).toHaveLength(0)
    expect(missing.siteverify.seen).toHaveLength(0)
  })

  it('skips verification when Turnstile is off', async () => {
    const { ctx, upstreamCalls, siteverify } = context({})
    await handlers['auth.login'](ctx, input)
    expect(siteverify.seen).toHaveLength(0)
    expect(upstreamCalls).toHaveLength(1)
  })

  it('checks every login call with its own token', async () => {
    const { ctx, siteverify } = context({ turnstile })
    await handlers['auth.login'](ctx, { ...input, turnstileToken: 'one' })
    await handlers['auth.login'](ctx, { ...input, turnstileToken: 'two' })
    expect(siteverify.seen.map(s => (s.init.body as URLSearchParams).get('response'))).toEqual(['one', 'two'])
  })
})
