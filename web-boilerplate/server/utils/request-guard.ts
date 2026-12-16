export interface CsrfInput {
  method: string
  headers: Record<string, string | undefined>
  allowedOrigins: string[]
  requiredHeader: string
}

export type CsrfResult = { ok: true } | { ok: false, reason: string }

export function checkCsrf(input: CsrfInput): CsrfResult {
  const { headers } = input
  if (input.method.toUpperCase() !== 'POST') return { ok: false, reason: 'method' }
  if (headers[input.requiredHeader] !== '1') return { ok: false, reason: 'missing_header' }
  const site = headers['sec-fetch-site']
  if (site && site !== 'same-origin') return { ok: false, reason: 'cross_site' }
  const origin = headers.origin
  if (!origin || !input.allowedOrigins.includes(origin)) return { ok: false, reason: 'origin' }
  const contentType = (headers['content-type'] ?? '').toLowerCase()
  if (!contentType.startsWith('application/jose')) return { ok: false, reason: 'content_type' }
  return { ok: true }
}

export class RateLimiter {
  private readonly hits = new Map<string, { count: number, reset: number }>()
  private readonly limit: number
  private readonly windowMs: number
  private readonly now: () => number

  constructor(limit: number, windowMs = 60_000, now: () => number = Date.now) {
    this.limit = limit
    this.windowMs = windowMs
    this.now = now
  }

  consume(key: string): { allowed: boolean, retryAfterSeconds: number } {
    const now = this.now()
    if (this.hits.size > 10_000) {
      for (const [k, v] of this.hits) if (v.reset <= now) this.hits.delete(k)
    }
    const entry = this.hits.get(key)
    if (!entry || entry.reset <= now) {
      this.hits.set(key, { count: 1, reset: now + this.windowMs })
      return { allowed: true, retryAfterSeconds: 0 }
    }
    entry.count += 1
    return { allowed: entry.count <= this.limit, retryAfterSeconds: Math.ceil((entry.reset - now) / 1000) }
  }
}

export class ReplayGuard {
  private readonly seen = new Map<string, number>()
  private readonly ttlMs: number
  private readonly now: () => number

  constructor(ttlMs = 5 * 60_000, now: () => number = Date.now) {
    this.ttlMs = ttlMs
    this.now = now
  }

  check(id: string): boolean {
    const now = this.now()
    if (this.seen.size > 50_000) {
      for (const [k, v] of this.seen) if (v <= now) this.seen.delete(k)
    }
    const expiry = this.seen.get(id)
    if (expiry !== undefined && expiry > now) return false
    this.seen.set(id, now + this.ttlMs)
    return true
  }
}
