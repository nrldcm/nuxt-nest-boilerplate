import type { H3Event } from 'h3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clientInfoOf, requestIpOf } from '../../server/utils/session'

const env = vi.hoisted(() => ({ trustProxy: false, forwardClientIp: true }))

vi.mock('../../server/utils/env', () => ({ getEnv: () => env }))
vi.mock('../../server/utils/runtime', () => ({ getRuntime: () => ({}) }))

const visitor = (headers: Record<string, string>) => ({ headers }) as unknown as H3Event
const EDGE = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0'

beforeEach(() => {
  env.trustProxy = false
  vi.stubGlobal('getRequestHeader', (event: { headers: Record<string, string> }, name: string) => event.headers[name])
  vi.stubGlobal('getRequestIP', () => '203.0.113.9')
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('clientInfoOf', () => {
  it('passes on the visitor\'s address and browser', () => {
    expect(clientInfoOf(visitor({ 'user-agent': EDGE }))).toEqual({ clientIp: '203.0.113.9', userAgent: EDGE, edge: undefined })
    expect(clientInfoOf(visitor({ 'user-agent': 'x'.repeat(1000) })).userAgent).toHaveLength(255)
    expect(clientInfoOf(visitor({})).userAgent).toBeUndefined()
  })

  it('believes location headers only from a trusted proxy', () => {
    const headers = { 'cf-ipcountry': 'PH', 'cf-ipcity': 'Makati', 'cf-ray': 'abc' }
    expect(clientInfoOf(visitor(headers)).edge).toBeUndefined()
    env.trustProxy = true
    expect(clientInfoOf(visitor(headers)).edge).toEqual({ 'cf-ipcountry': 'PH', 'cf-ipcity': 'Makati' })
    expect(clientInfoOf(visitor({})).edge).toBeUndefined()
  })
})

describe('requestIpOf', () => {
  it('only passes on a real IP address', () => {
    env.trustProxy = true
    const seen: Array<unknown> = []
    vi.stubGlobal('getRequestIP', (_: unknown, options?: { xForwardedFor?: boolean }) => {
      seen.push(options)
      return options?.xForwardedFor ? 'evil, injected: 1' : '198.51.100.4'
    })
    expect(requestIpOf(visitor({}))).toBe('198.51.100.4')
    vi.stubGlobal('getRequestIP', () => '2001:db8::1')
    expect(requestIpOf(visitor({}))).toBe('2001:db8::1')
    vi.stubGlobal('getRequestIP', () => '203.0.113.9')
    expect(requestIpOf(visitor({}))).toBe('203.0.113.9')
  })

  it('drops an address that is not an IP when no proxy is trusted', () => {
    vi.stubGlobal('getRequestIP', () => 'not-an-ip')
    expect(requestIpOf(visitor({}))).toBeUndefined()
  })
})
