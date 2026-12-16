import { CloudflareGeoLocator, IpInfoGeoLocator, NoGeoLocator, createGeoLocator } from './geo-locator.js';

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;

describe('NoGeoLocator', () => {
  it('knows nothing and sends nothing', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch');
    await expect(new NoGeoLocator().locate()).resolves.toBeNull();
    expect(fetcher).not.toHaveBeenCalled();
    fetcher.mockRestore();
  });
});

describe('CloudflareGeoLocator', () => {
  const geo = { country: 'PH', region: 'Metro Manila', city: 'Manila' };

  it('uses the edge headers of a signed request', async () => {
    await expect(new CloudflareGeoLocator().locate('203.0.113.9', { geo, signed: true })).resolves.toEqual({ country: 'PH', region: 'Metro Manila', city: 'Manila' });
  });

  it('fills what is missing with null', async () => {
    await expect(new CloudflareGeoLocator().locate('203.0.113.9', { geo: { country: 'PH' }, signed: true })).resolves.toEqual({ country: 'PH', region: null, city: null });
  });

  it.each([
    ['an unsigned request', { geo, signed: false }],
    ['a request without the headers', { signed: true }],
    ['no request', undefined],
  ])('ignores %s', async (_, request) => {
    await expect(new CloudflareGeoLocator().locate('203.0.113.9', request)).resolves.toBeNull();
  });
});

describe('IpInfoGeoLocator', () => {
  let clock = 0;
  const make = (fetcher: typeof fetch) => new IpInfoGeoLocator('token-1', fetcher, () => clock);
  beforeEach(() => {
    clock = 1_000_000;
  });

  it('looks a public address up with the token and normalizes the answer', async () => {
    const fetcher = vi.fn(async () => ok({ ip: '8.8.4.4', country: 'us', region: 'California', city: 'Mountain View', org: 'x' }));
    const geo = await make(fetcher as unknown as typeof fetch).locate('8.8.4.4');
    expect(geo).toEqual({ country: 'US', region: 'California', city: 'Mountain View' });
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://ipinfo.io/8.8.4.4/json');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer token-1');
  });

  it.each(['10.0.0.1', '127.0.0.1', '::1', 'garbage', '::ffff:192.168.1.1'])('never sends %s to the provider', async (ip) => {
    const fetcher = vi.fn();
    await expect(make(fetcher as unknown as typeof fetch).locate(ip)).resolves.toBeNull();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('caches an answer for 24 hours per address', async () => {
    const fetcher = vi.fn(async () => ok({ country: 'US' }));
    const locator = make(fetcher as unknown as typeof fetch);
    await locator.locate('8.8.4.4');
    clock += 23 * 3_600_000;
    await locator.locate('8.8.4.4');
    expect(fetcher).toHaveBeenCalledTimes(1);
    clock += 2 * 3_600_000;
    await locator.locate('8.8.4.4');
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('shares one request between concurrent lookups', async () => {
    const fetcher = vi.fn(async () => ok({ country: 'US' }));
    const locator = make(fetcher as unknown as typeof fetch);
    await Promise.all([locator.locate('8.8.4.4'), locator.locate('8.8.4.4')]);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a failing request', () => Promise.reject(new Error('network down'))],
    ['an HTTP error', async () => ({ ok: false, status: 429 }) as Response],
    ['a body that is not JSON', async () => ({ ok: true, status: 200, json: async () => Promise.reject(new SyntaxError('bad')) }) as unknown as Response],
  ])('answers null on %s and does not retry for 5 minutes', async (_, behaviour) => {
    const fetcher = vi.fn(behaviour);
    const locator = make(fetcher as unknown as typeof fetch);
    await expect(locator.locate('8.8.4.4')).resolves.toBeNull();
    clock += 4 * 60_000;
    await expect(locator.locate('8.8.4.4')).resolves.toBeNull();
    expect(fetcher).toHaveBeenCalledTimes(1);
    clock += 2 * 60_000;
    await locator.locate('8.8.4.4');
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('remembers a definite "nowhere" for a day like any other answer', async () => {
    const fetcher = vi.fn(async () => ok({ bogon: true }));
    const locator = make(fetcher as unknown as typeof fetch);
    await expect(locator.locate('8.8.4.4')).resolves.toBeNull();
    clock += 3_600_000;
    await locator.locate('8.8.4.4');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('drops a country that is not a two-letter code', async () => {
    const fetcher = vi.fn(async () => ok({ country: 'Philippines', city: 'Manila' }));
    await expect(make(fetcher as unknown as typeof fetch).locate('8.8.4.4')).resolves.toEqual({ country: null, region: null, city: 'Manila' });
  });
});

describe('createGeoLocator', () => {
  it('defaults to no lookup', () => {
    expect(createGeoLocator('none', undefined)).toBeInstanceOf(NoGeoLocator);
  });

  it('picks the provider', () => {
    expect(createGeoLocator('cloudflare', undefined)).toBeInstanceOf(CloudflareGeoLocator);
    expect(createGeoLocator('ipinfo', 'token')).toBeInstanceOf(IpInfoGeoLocator);
  });

  it('never calls a provider it has no token for', () => {
    expect(createGeoLocator('ipinfo', undefined)).toBeInstanceOf(NoGeoLocator);
  });

  it('marks only the network lookup as deferred', () => {
    expect(new IpInfoGeoLocator('t').deferred).toBe(true);
    expect(new CloudflareGeoLocator().deferred).toBe(false);
  });
});
