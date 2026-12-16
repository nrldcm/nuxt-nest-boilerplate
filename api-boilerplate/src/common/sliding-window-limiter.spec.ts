import { SlidingWindowLimiter } from './sliding-window-limiter.js';

describe('SlidingWindowLimiter', () => {
  it('allows up to the limit, then reports when to retry', () => {
    const limiter = new SlidingWindowLimiter(3, 3_600_000);
    for (let i = 0; i < 3; i++) expect(limiter.hit('a', 1000 + i).allowed).toBe(true);
    const blocked = limiter.hit('a', 2000);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBe(3599);
  });

  it('tracks keys independently and frees them after the window', () => {
    const limiter = new SlidingWindowLimiter(1, 1000);
    expect(limiter.hit('a', 0).allowed).toBe(true);
    expect(limiter.hit('b', 0).allowed).toBe(true);
    expect(limiter.hit('a', 500).allowed).toBe(false);
    expect(limiter.hit('a', 1001).allowed).toBe(true);
  });

  it('does not count refused hits against the window', () => {
    const limiter = new SlidingWindowLimiter(1, 1000);
    limiter.hit('a', 0);
    for (let t = 1; t < 900; t += 100) limiter.hit('a', t);
    expect(limiter.hit('a', 1001).allowed).toBe(true);
  });

  it('evicts the oldest keys beyond its capacity', () => {
    const limiter = new SlidingWindowLimiter(1, 1000, 2);
    limiter.hit('a', 0);
    limiter.hit('b', 0);
    limiter.hit('c', 0);
    expect(limiter.hit('a', 1).allowed).toBe(true);
  });
});
