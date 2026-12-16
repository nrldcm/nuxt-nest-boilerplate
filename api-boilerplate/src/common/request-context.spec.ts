import type { NextFunction, Request, Response } from 'express';
import { currentRequest, readGeoHints, requestContextMiddleware, runWithRequestContext, type RequestContext } from './request-context.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function invoke(headers: Record<string, string>, ip: string | null = '203.0.113.7') {
  const req = { ip: ip ?? undefined, header: (name: string) => headers[name.toLowerCase()] } as unknown as Request;
  const setHeader = vi.fn();
  const res = { setHeader } as unknown as Response;
  let seen: RequestContext | undefined;
  const next: NextFunction = () => {
    seen = currentRequest();
  };
  requestContextMiddleware(req, res, next);
  return { seen: seen!, setHeader };
}

describe('requestContextMiddleware', () => {
  it('keeps a well-formed incoming X-Request-Id', () => {
    const { seen, setHeader } = invoke({ 'x-request-id': 'abc-123_XYZ.9' });
    expect(seen.requestId).toBe('abc-123_XYZ.9');
    expect(setHeader).toHaveBeenCalledWith('X-Request-Id', 'abc-123_XYZ.9');
  });

  it.each(['short', 'a'.repeat(65), 'has space in it', 'inject\r\nSet-Cookie: x=1', '<script>alert(1)</script>', 'abc/def/ghi'])(
    'replaces an unsafe X-Request-Id %j with a UUID',
    (incoming) => {
      const { seen, setHeader } = invoke({ 'x-request-id': incoming });
      expect(seen.requestId).toMatch(UUID);
      expect(setHeader).toHaveBeenCalledWith('X-Request-Id', seen.requestId);
    },
  );

  it('generates a UUID when none is sent', () => {
    expect(invoke({}).seen.requestId).toMatch(UUID);
  });

  it('generates a different id per request', () => {
    expect(invoke({}).seen.requestId).not.toBe(invoke({}).seen.requestId);
  });

  it('captures the ip and a truncated user agent', () => {
    const { seen } = invoke({ 'user-agent': 'x'.repeat(400) });
    expect(seen.ip).toBe('203.0.113.7');
    expect(seen.userAgent).toHaveLength(255);
  });

  it('falls back when ip and user agent are missing', () => {
    const { seen } = invoke({}, null);
    expect(seen.ip).toBe('0.0.0.0');
    expect(seen.userAgent).toBeNull();
  });

  it('is not visible outside the request', () => {
    invoke({});
    expect(currentRequest()).toBeUndefined();
  });
});

describe('runWithRequestContext', () => {
  it('propagates across awaits and isolates concurrent requests', async () => {
    const read = async (id: string, delay: number) =>
      runWithRequestContext({ requestId: id, ip: '127.0.0.1', userAgent: null }, async () => {
        await new Promise((resolve) => setTimeout(resolve, delay));
        await Promise.resolve();
        return currentRequest()?.requestId;
      });
    await expect(Promise.all([read('request-a-1', 20), read('request-b-2', 5)])).resolves.toEqual(['request-a-1', 'request-b-2']);
  });

  it('returns the callback result', () => {
    expect(runWithRequestContext({ requestId: 'r-12345678', ip: '::1', userAgent: 'ua' }, () => 42)).toBe(42);
  });
});

describe('edge location headers', () => {
  const read = (headers: Record<string, string>) => readGeoHints((name) => headers[name]);

  it('reads country, region and city', () => {
    expect(read({ 'cf-ipcountry': 'ph', 'cf-region': 'Metro Manila', 'cf-ipcity': 'Manila' })).toEqual({ country: 'PH', region: 'Metro Manila', city: 'Manila' });
  });

  it('returns nothing when no header is present', () => {
    expect(read({})).toBeUndefined();
  });

  it.each(['XX', 'T1', 'PHL', 'p', '', '1A'])('ignores the country %j', (country) => {
    expect(read({ 'cf-ipcountry': country, 'cf-ipcity': 'Manila' })).toEqual({ city: 'Manila' });
  });

  it('strips control characters, trims and limits the length of places', () => {
    const hints = read({ 'cf-ipcity': '  Ma\u0000ni\u001fla  ', 'cf-region': 'R'.repeat(300) });
    expect(hints).toEqual({ city: 'Manila', region: 'R'.repeat(100) });
    expect(read({ 'cf-ipcity': '   ' })).toBeUndefined();
  });

  it('keeps them on the request context', () => {
    const headers: Record<string, string> = { 'cf-ipcountry': 'PH' };
    const req = { ip: '203.0.113.7', header: (name: string) => headers[name.toLowerCase()] } as unknown as Request;
    let seen: RequestContext | undefined;
    requestContextMiddleware(req, { setHeader: vi.fn() } as unknown as Response, () => void (seen = currentRequest()));
    expect(seen?.geo).toEqual({ country: 'PH' });
    expect(seen?.signed).toBeUndefined();
  });
});
