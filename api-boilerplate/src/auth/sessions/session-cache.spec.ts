import { SessionStateCache } from './session-cache.js';

describe('SessionStateCache', () => {
  let clock = 1_000;
  const make = (ttl = 5_000, max = 10_000) => new SessionStateCache(ttl, max, () => clock);
  beforeEach(() => {
    clock = 1_000;
  });

  it('knows nothing about a session it has not seen', () => {
    expect(make().isEnded('s1')).toBeUndefined();
  });

  it('trusts a live session only for the TTL', () => {
    const cache = make();
    cache.markAlive('s1', 'u1');
    expect(cache.isEnded('s1')).toBe(false);
    clock += 4_999;
    expect(cache.isEnded('s1')).toBe(false);
    clock += 1;
    expect(cache.isEnded('s1')).toBeUndefined();
    expect(cache.size).toBe(0);
  });

  it('does not cache live sessions at all with a zero TTL', () => {
    const cache = make(0);
    cache.markAlive('s1', 'u1');
    expect(cache.isEnded('s1')).toBeUndefined();
  });

  it('turns a live session into an ended one at once', () => {
    const cache = make();
    cache.markAlive('s1', 'u1');
    cache.markEnded('s1', 'u1');
    expect(cache.isEnded('s1')).toBe(true);
  });

  it('keeps an ended session far longer than the live TTL', () => {
    const cache = make();
    cache.markEnded('s1', 'u1');
    clock += 600_000;
    expect(cache.isEnded('s1')).toBe(true);
  });

  it('ends every remembered session of one user and nobody else', () => {
    const cache = make();
    cache.markAlive('s1', 'u1');
    cache.markAlive('s2', 'u1');
    cache.markAlive('s3', 'u2');
    cache.markUserEnded('u1');
    expect([cache.isEnded('s1'), cache.isEnded('s2'), cache.isEnded('s3')]).toEqual([true, true, false]);
  });

  it('stays bounded, dropping the oldest entries', () => {
    const cache = make(5_000, 3);
    for (const id of ['a', 'b', 'c', 'd']) cache.markAlive(id, 'u1');
    expect(cache.size).toBe(3);
    expect(cache.isEnded('a')).toBeUndefined();
    expect(cache.isEnded('d')).toBe(false);
  });
});
