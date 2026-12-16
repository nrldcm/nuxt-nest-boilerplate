import { describe, expect, it } from 'vitest'
import { buildCsp } from '../../server/utils/csp'

const base = { cookieSecure: true, nonce: 'abc123' }

function directive(csp: string, name: string): string[] {
  return csp.split('; ').find(d => d.startsWith(`${name} `))?.split(' ').slice(1) ?? []
}

describe('content security policy', () => {
  it('allows only challenges.cloudflare.com for Turnstile in production', () => {
    const csp = buildCsp({ ...base, production: true, turnstile: true })
    expect(directive(csp, 'script-src')).toEqual(['\'self\'', '\'nonce-abc123\'', 'https://challenges.cloudflare.com'])
    expect(directive(csp, 'frame-src')).toEqual(['https://challenges.cloudflare.com'])
    expect(directive(csp, 'connect-src')).toEqual(['\'self\'', 'https://challenges.cloudflare.com'])
    expect(csp.match(/https:\/\/[a-z.]+/g)!.every(origin => origin === 'https://challenges.cloudflare.com')).toBe(true)
    expect(csp).not.toContain('unsafe-eval')
    expect(directive(csp, 'frame-ancestors')).toEqual(['\'none\''])
  })

  it('stays closed when Turnstile is off', () => {
    const csp = buildCsp({ ...base, production: true, turnstile: false })
    expect(csp).not.toContain('cloudflare')
    expect(csp).not.toContain('frame-src')
    expect(directive(csp, 'connect-src')).toEqual(['\'self\''])
  })

  it('keeps the development policy permissive but still scoped to Cloudflare', () => {
    const csp = buildCsp({ ...base, production: false, turnstile: true })
    expect(directive(csp, 'script-src')).toContain('https://challenges.cloudflare.com')
    expect(directive(csp, 'frame-src')).toEqual(['https://challenges.cloudflare.com'])
  })
})
