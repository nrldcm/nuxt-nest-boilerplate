export interface TokenPair {
  accessToken: string
  refreshToken: string
  expiresIn: number
}

export interface TokenRefresherOptions {
  graceMs: number
  now?: () => number
  maxEntries?: number
}

async function fingerprint(value: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('')
}

export class TokenRefresher {
  private readonly inflight = new Map<string, Promise<TokenPair>>()
  private readonly recent = new Map<string, { pair: TokenPair, at: number }>()
  private readonly doRefresh: (refreshToken: string) => Promise<TokenPair>
  private readonly graceMs: number
  private readonly now: () => number
  private readonly maxEntries: number

  constructor(doRefresh: (refreshToken: string) => Promise<TokenPair>, options: TokenRefresherOptions) {
    this.doRefresh = doRefresh
    this.graceMs = options.graceMs
    this.now = options.now ?? Date.now
    this.maxEntries = options.maxEntries ?? 1000
  }

  private prune(): void {
    const cutoff = this.now() - this.graceMs
    for (const [key, entry] of this.recent) {
      if (entry.at < cutoff) this.recent.delete(key)
    }
    while (this.recent.size > this.maxEntries) {
      const oldest = this.recent.keys().next().value
      if (oldest === undefined) break
      this.recent.delete(oldest)
    }
  }

  async refresh(refreshToken: string): Promise<TokenPair> {
    const key = await fingerprint(refreshToken)
    this.prune()
    const replay = this.recent.get(key)
    if (replay) return replay.pair
    const pending = this.inflight.get(key)
    if (pending) return pending

    const started = this.doRefresh(refreshToken)
      .then((pair) => {
        if (this.graceMs > 0) this.recent.set(key, { pair, at: this.now() })
        return pair
      })
      .finally(() => {
        this.inflight.delete(key)
      })
    this.inflight.set(key, started)
    return started
  }

  clear(): void {
    this.inflight.clear()
    this.recent.clear()
  }
}
