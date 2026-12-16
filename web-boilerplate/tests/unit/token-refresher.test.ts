import { describe, expect, it, vi } from 'vitest'
import { TokenRefresher, type TokenPair } from '../../server/utils/token-refresher'

function pair(n: number): TokenPair {
  return { accessToken: `at-${n}`, refreshToken: `rt-${n}`, expiresIn: 900 }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const tick = () => new Promise(resolve => setTimeout(resolve, 25))

describe('TokenRefresher', () => {
  it('rotates a refresh token once for concurrent callers', async () => {
    const gate = deferred<TokenPair>()
    const doRefresh = vi.fn(() => gate.promise)
    const refresher = new TokenRefresher(doRefresh, { graceMs: 20_000 })

    const calls = Array.from({ length: 10 }, () => refresher.refresh('rt-0'))
    await tick()
    gate.resolve(pair(1))
    const results = await Promise.all(calls)

    expect(doRefresh).toHaveBeenCalledTimes(1)
    expect(doRefresh).toHaveBeenCalledWith('rt-0')
    for (const result of results) expect(result).toEqual(pair(1))
  })

  it('answers late requests that still carry the old token from the grace cache', async () => {
    let now = 0
    const doRefresh = vi.fn(async () => pair(1))
    const refresher = new TokenRefresher(doRefresh, { graceMs: 20_000, now: () => now })

    await refresher.refresh('rt-0')
    now = 5_000
    expect(await refresher.refresh('rt-0')).toEqual(pair(1))
    expect(doRefresh).toHaveBeenCalledTimes(1)

    now = 21_000
    await refresher.refresh('rt-0')
    expect(doRefresh).toHaveBeenCalledTimes(2)
  })

  it('does not share results between different refresh tokens', async () => {
    const doRefresh = vi.fn(async (token: string) => ({ accessToken: `at-for-${token}`, refreshToken: `${token}-next`, expiresIn: 900 }))
    const refresher = new TokenRefresher(doRefresh, { graceMs: 20_000 })
    const [a, b] = await Promise.all([refresher.refresh('rt-a'), refresher.refresh('rt-b')])
    expect(a.accessToken).toBe('at-for-rt-a')
    expect(b.accessToken).toBe('at-for-rt-b')
    expect(doRefresh).toHaveBeenCalledTimes(2)
  })

  it('shares a failure with concurrent callers but does not cache it', async () => {
    const gate = deferred<TokenPair>()
    const doRefresh = vi.fn()
      .mockImplementationOnce(() => gate.promise)
      .mockImplementationOnce(async () => pair(2))
    const refresher = new TokenRefresher(doRefresh, { graceMs: 20_000 })

    const first = refresher.refresh('rt-0')
    const second = refresher.refresh('rt-0')
    const settled = Promise.allSettled([first, second])
    await tick()
    gate.reject(new Error('revoked'))
    const results = await settled
    expect(results.map(r => r.status)).toEqual(['rejected', 'rejected'])
    expect(doRefresh).toHaveBeenCalledTimes(1)

    expect(await refresher.refresh('rt-0')).toEqual(pair(2))
    expect(doRefresh).toHaveBeenCalledTimes(2)
  })

  it('skips the grace cache when the window is zero', async () => {
    const doRefresh = vi.fn(async () => pair(1))
    const refresher = new TokenRefresher(doRefresh, { graceMs: 0 })
    await refresher.refresh('rt-0')
    await refresher.refresh('rt-0')
    expect(doRefresh).toHaveBeenCalledTimes(2)
  })

  it('bounds the cache size', async () => {
    const doRefresh = vi.fn(async (token: string) => ({ accessToken: token, refreshToken: token, expiresIn: 1 }))
    const refresher = new TokenRefresher(doRefresh, { graceMs: 60_000, maxEntries: 3 })
    for (let i = 0; i < 6; i++) await refresher.refresh(`rt-${i}`)
    await refresher.refresh('rt-0')
    expect(doRefresh).toHaveBeenCalledTimes(7)
  })
})
