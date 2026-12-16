const ENDED_TTL_MS = 3_600_000;

interface Entry {
  userId: string;
  ended: boolean;
  expiresAt: number;
}

/**
 * Whether a session has ended, remembered for a short time so most requests skip the lookup. A live session is
 * trusted for `aliveTtlMs`; an ended one is remembered much longer because a session never comes back.
 * Ending a session in this process updates the cache at once, so the delay applies to other instances only.
 */
export class SessionStateCache {
  private readonly entries = new Map<string, Entry>();
  private readonly byUser = new Map<string, Set<string>>();

  constructor(
    private readonly aliveTtlMs: number,
    private readonly maxEntries = 10_000,
    private readonly now: () => number = Date.now,
  ) {}

  /** `true` ended, `false` alive, `undefined` unknown or stale. */
  isEnded(sessionId: string): boolean | undefined {
    const entry = this.entries.get(sessionId);
    if (!entry) return undefined;
    if (entry.expiresAt <= this.now()) {
      this.remove(sessionId, entry);
      return undefined;
    }
    return entry.ended;
  }

  markAlive(sessionId: string, userId: string): void {
    if (this.aliveTtlMs <= 0) return;
    this.store(sessionId, { userId, ended: false, expiresAt: this.now() + this.aliveTtlMs });
  }

  markEnded(sessionId: string, userId: string): void {
    this.store(sessionId, { userId, ended: true, expiresAt: this.now() + ENDED_TTL_MS });
  }

  /** Every session of the user ended: whatever is remembered about them is now `ended`. */
  markUserEnded(userId: string): void {
    for (const sessionId of this.byUser.get(userId) ?? []) {
      const entry = this.entries.get(sessionId);
      if (entry) {
        entry.ended = true;
        entry.expiresAt = this.now() + ENDED_TTL_MS;
      }
    }
  }

  get size(): number {
    return this.entries.size;
  }

  private store(sessionId: string, entry: Entry): void {
    const previous = this.entries.get(sessionId);
    if (previous) this.remove(sessionId, previous);
    while (this.entries.size >= this.maxEntries) {
      const oldest = this.entries.entries().next().value;
      if (!oldest) break;
      this.remove(oldest[0], oldest[1]);
    }
    this.entries.set(sessionId, entry);
    const owned = this.byUser.get(entry.userId) ?? new Set<string>();
    owned.add(sessionId);
    this.byUser.set(entry.userId, owned);
  }

  private remove(sessionId: string, entry: Entry): void {
    this.entries.delete(sessionId);
    const owned = this.byUser.get(entry.userId);
    owned?.delete(sessionId);
    if (owned?.size === 0) this.byUser.delete(entry.userId);
  }
}
