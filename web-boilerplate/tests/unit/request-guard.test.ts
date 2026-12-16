import { describe, expect, it } from 'vitest'
import { RateLimiter, ReplayGuard, checkCsrf } from '../../server/utils/request-guard'

const base = {
  method: 'POST',
  allowedOrigins: ['http://localhost:3001'],
  requiredHeader: 'x-rpc',
  headers: {
    'origin': 'http://localhost:3001',
    'x-rpc': '1',
    'sec-fetch-site': 'same-origin',
    'content-type': 'application/jose'
  } as Record<string, string | undefined>
}

describe('checkCsrf', () => {
  it('accepts a same-origin POST with the custom header', () => {
    expect(checkCsrf(base)).toEqual({ ok: true })
  })

  it('accepts clients that send no Sec-Fetch-Site', () => {
    const { 'sec-fetch-site': _omit, ...headers } = base.headers
    expect(checkCsrf({ ...base, headers })).toEqual({ ok: true })
  })

  it('rejects other methods', () => {
    expect(checkCsrf({ ...base, method: 'GET' })).toEqual({ ok: false, reason: 'method' })
    expect(checkCsrf({ ...base, method: 'PUT' })).toEqual({ ok: false, reason: 'method' })
  })

  it('rejects a missing custom header', () => {
    expect(checkCsrf({ ...base, headers: { ...base.headers, 'x-rpc': undefined } })).toEqual({ ok: false, reason: 'missing_header' })
  })

  it('rejects cross-site and same-site fetches', () => {
    expect(checkCsrf({ ...base, headers: { ...base.headers, 'sec-fetch-site': 'cross-site' } })).toEqual({ ok: false, reason: 'cross_site' })
    expect(checkCsrf({ ...base, headers: { ...base.headers, 'sec-fetch-site': 'same-site' } })).toEqual({ ok: false, reason: 'cross_site' })
  })

  it('rejects a missing or foreign Origin', () => {
    expect(checkCsrf({ ...base, headers: { ...base.headers, origin: undefined } })).toEqual({ ok: false, reason: 'origin' })
    expect(checkCsrf({ ...base, headers: { ...base.headers, origin: 'https://evil.example' } })).toEqual({ ok: false, reason: 'origin' })
    expect(checkCsrf({ ...base, headers: { ...base.headers, origin: 'http://localhost:3001.evil.example' } })).toEqual({ ok: false, reason: 'origin' })
  })

  it('rejects other content types', () => {
    expect(checkCsrf({ ...base, headers: { ...base.headers, 'content-type': 'application/json' } })).toEqual({ ok: false, reason: 'content_type' })
    expect(checkCsrf({ ...base, headers: { ...base.headers, 'content-type': 'text/plain' } })).toEqual({ ok: false, reason: 'content_type' })
  })
})

describe('RateLimiter', () => {
  it('allows up to the limit and then blocks until the window resets', () => {
    let now = 0
    const limiter = new RateLimiter(3, 60_000, () => now)
    expect([1, 2, 3].map(() => limiter.consume('ip').allowed)).toEqual([true, true, true])
    const blocked = limiter.consume('ip')
    expect(blocked.allowed).toBe(false)
    expect(blocked.retryAfterSeconds).toBe(60)
    expect(limiter.consume('other').allowed).toBe(true)
    now = 60_001
    expect(limiter.consume('ip').allowed).toBe(true)
  })
})

describe('ReplayGuard', () => {
  it('accepts an id once within its lifetime', () => {
    let now = 0
    const guard = new ReplayGuard(1000, () => now)
    expect(guard.check('a')).toBe(true)
    expect(guard.check('a')).toBe(false)
    expect(guard.check('b')).toBe(true)
    now = 1001
    expect(guard.check('a')).toBe(true)
  })
})
