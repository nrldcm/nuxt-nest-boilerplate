import { Leases, type LeaseStore } from './lease.service.js';

/** The same rules as the table: a name is held until it expires, and only its holder may renew it. */
class MemoryStore implements LeaseStore {
  readonly rows = new Map<string, { holder: string; expiresAt: Date }>();

  async insert(name: string, holder: string, expiresAt: Date): Promise<boolean> {
    if (this.rows.has(name)) return false;
    this.rows.set(name, { holder, expiresAt });
    return true;
  }

  async takeOver(name: string, holder: string, expiresAt: Date, now: Date): Promise<boolean> {
    const row = this.rows.get(name);
    if (!row || (row.holder !== holder && row.expiresAt >= now)) return false;
    this.rows.set(name, { holder, expiresAt });
    return true;
  }

  async remove(name: string, holder: string): Promise<void> {
    if (this.rows.get(name)?.holder === holder) this.rows.delete(name);
  }

  async purgeExpired(before: Date): Promise<void> {
    for (const [name, row] of this.rows) if (row.expiresAt < before) this.rows.delete(name);
  }
}

const T0 = new Date('2026-12-15T10:00:00Z');
const after = (seconds: number) => new Date(T0.getTime() + seconds * 1000);

describe('Leases', () => {
  it('gives a name to exactly one holder at a time', async () => {
    const store = new MemoryStore();
    const a = new Leases(store, 'a', 60_000);
    const b = new Leases(store, 'b', 60_000);
    const results = await Promise.all([a.acquire('activity:1', T0), b.acquire('activity:1', T0)]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await b.acquire('activity:1', after(30))).toBe(false);
  });

  it('lets other names be held at the same time', async () => {
    const store = new MemoryStore();
    expect(await new Leases(store, 'a', 60_000).acquire('activity:1', T0)).toBe(true);
    expect(await new Leases(store, 'b', 60_000).acquire('activity:2', T0)).toBe(true);
  });

  it('lets the holder renew its own lease', async () => {
    const store = new MemoryStore();
    const a = new Leases(store, 'a', 60_000);
    await a.acquire('activity:1', T0);
    expect(await a.acquire('activity:1', after(50))).toBe(true);
    expect(await new Leases(store, 'b', 60_000).acquire('activity:1', after(100))).toBe(false);
  });

  it('lets another instance take over once the holder of a crashed run has let it expire', async () => {
    const store = new MemoryStore();
    const crashed = new Leases(store, 'crashed', 60_000);
    const survivor = new Leases(store, 'survivor', 60_000);
    await crashed.acquire('activity:1', T0);
    expect(await survivor.acquire('activity:1', after(59))).toBe(false);
    expect(await survivor.acquire('activity:1', after(61))).toBe(true);
    expect(await crashed.acquire('activity:1', after(62))).toBe(false);
  });

  it('frees the name on release, but only for its holder', async () => {
    const store = new MemoryStore();
    const a = new Leases(store, 'a', 60_000);
    const b = new Leases(store, 'b', 60_000);
    await a.acquire('activity:1', T0);
    await b.release('activity:1');
    expect(await b.acquire('activity:1', after(1))).toBe(false);
    await a.release('activity:1');
    expect(await b.acquire('activity:1', after(2))).toBe(true);
  });

  it('forgets leases that expired long ago', async () => {
    const store = new MemoryStore();
    await new Leases(store, 'a', 60_000).acquire('old', T0);
    await new Leases(store, 'a', 60_000).purge(after(3600));
    expect(store.rows.has('old')).toBe(true);
    await new Leases(store, 'a', 60_000).purge(after(2 * 86_400));
    expect(store.rows.has('old')).toBe(false);
  });
});
