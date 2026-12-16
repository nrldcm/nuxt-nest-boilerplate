import { EventEmitter } from 'node:events';
import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { NextFunction, Request, Response } from 'express';
import { FindOperator, type Repository } from 'typeorm';
import { runWithRequestContext } from '../common/request-context.js';
import type { Env } from '../config/env.js';
import type { MetricsService } from '../metrics/metrics.service.js';
import type { AuditLogEntity } from './entities/audit-log.entity.js';
import { RequestAuditService, sanitizeHeaders } from './request-audit.service.js';

interface FakeRequestInit {
  method?: string;
  path?: string;
  baseUrl?: string;
  routePath?: string;
  ip?: string;
  query?: Record<string, unknown>;
  headers?: Record<string, string | string[] | undefined>;
  user?: unknown;
}

function fakeRequest(init: FakeRequestInit = {}): Request {
  const headers = init.headers ?? {};
  return {
    method: init.method ?? 'GET',
    path: init.path ?? '/api/v1/users',
    baseUrl: init.baseUrl ?? '',
    route: init.routePath === undefined ? undefined : { path: init.routePath },
    ip: init.ip ?? '203.0.113.7',
    query: init.query ?? {},
    headers,
    user: init.user,
    header: (name: string) => {
      const value = headers[name.toLowerCase()];
      return Array.isArray(value) ? value.join(', ') : value;
    },
  } as unknown as Request;
}

function fakeResponse(statusCode = 200, responseHeaders: Record<string, string> = {}): Response & EventEmitter {
  return Object.assign(new EventEmitter(), {
    statusCode,
    getHeader: (name: string) => responseHeaders[name.toLowerCase()],
  }) as unknown as Response & EventEmitter;
}

function setup(options: Partial<Pick<Env, 'AUDIT_LOG_ENABLED' | 'AUDIT_LOG_STDOUT' | 'AUDIT_LOG_RETENTION_DAYS'>> = {}) {
  const values = { AUDIT_LOG_ENABLED: true, AUDIT_LOG_STDOUT: false, AUDIT_LOG_RETENTION_DAYS: 90, ...options };
  const config = { get: (key: keyof typeof values) => values[key] } as unknown as ConfigService<Env, true>;
  const batches: AuditLogEntity[][] = [];
  const repository = {
    insert: vi.fn(async (rows: AuditLogEntity[]) => void batches.push(rows)),
    find: vi.fn(async (_options: unknown): Promise<{ id: string }[]> => [{ id: 'a' }, { id: 'b' }]),
    delete: vi.fn(async (ids: string[]) => ({ affected: ids.length, raw: [] })),
  };
  const metrics = { observeRequest: vi.fn(), countDroppedAuditLogs: vi.fn() };
  const service = new RequestAuditService(
    repository as unknown as Repository<AuditLogEntity>,
    metrics as unknown as MetricsService,
    config,
  );
  const middleware = service.middleware();
  const send = (req: Request, res = fakeResponse()) => {
    const next = vi.fn() as unknown as NextFunction;
    middleware(req, res, next);
    expect(next).toHaveBeenCalledTimes(1);
    res.emit('finish');
    return res;
  };
  const stored = async () => {
    await service.flush();
    return batches.flat();
  };
  return { service, repository, metrics, batches, send, stored };
}

describe('sanitizeHeaders', () => {
  it('drops the response encryption key header', () => {
    expect(sanitizeHeaders({ 'x-response-key': 'A'.repeat(300), accept: '*/*' })).toEqual({ accept: '*/*' });
  });

  it('drops the request signature but keeps the other signature headers', () => {
    expect(
      sanitizeHeaders({ 'x-signature': 'sig', 'x-signature-key-id': 'k1', 'x-signature-timestamp': '1', 'x-signature-nonce': 'n' }),
    ).toEqual({ 'x-signature-key-id': 'k1', 'x-signature-timestamp': '1', 'x-signature-nonce': '[REDACTED]' });
  });

  it('never keeps the id of a remembered device or a verification token', () => {
    expect(sanitizeHeaders({ 'x-device-id': 'd', 'x-step-up': 's' })).toEqual({ 'x-device-id': '[REDACTED]', 'x-step-up': '[REDACTED]' });
  });

  it('redacts credentials and cookies', () => {
    const result = sanitizeHeaders({
      authorization: 'Bearer abc',
      'proxy-authorization': 'Basic x',
      cookie: 'sid=1',
      'set-cookie': ['a=1', 'b=2'],
      'x-api-key': 'k',
      'x-auth-token': 't',
      'x-csrf-token': 'c',
      'x-xsrf-token': 'x',
      accept: 'application/json',
    });
    expect(result).toEqual({
      authorization: '[REDACTED]',
      'proxy-authorization': '[REDACTED]',
      cookie: '[REDACTED]',
      'set-cookie': '[REDACTED]',
      'x-api-key': '[REDACTED]',
      'x-auth-token': '[REDACTED]',
      'x-csrf-token': '[REDACTED]',
      'x-xsrf-token': '[REDACTED]',
      accept: 'application/json',
    });
  });

  it('joins repeated headers, truncates long values and skips undefined ones', () => {
    const result = sanitizeHeaders({ 'x-forwarded-for': ['1.1.1.1', '2.2.2.2'], 'x-long': 'a'.repeat(2000), 'x-none': undefined });
    expect(result['x-forwarded-for']).toBe('1.1.1.1, 2.2.2.2');
    expect(result['x-long']).toHaveLength(512);
    expect(result).not.toHaveProperty('x-none');
  });

  it('keeps at most 50 headers', () => {
    const headers = Object.fromEntries(Array.from({ length: 80 }, (_, i) => [`x-h${i}`, 'v']));
    expect(Object.keys(sanitizeHeaders(headers))).toHaveLength(50);
  });
});

describe('RequestAuditService', () => {
  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('records a complete entry when the response finishes', async () => {
    const { send, stored, metrics } = setup();
    const user = { id: '11111111-1111-4111-8111-111111111111' };
    const req = fakeRequest({
      method: 'PATCH',
      path: '/api/v1/users/22222222-2222-4222-8222-222222222222',
      routePath: '/api/v1/users/:id',
      user,
      headers: {
        'user-agent': 'Mozilla/5.0',
        origin: 'https://app.example.com',
        referer: 'https://app.example.com/users',
        'content-length': '42',
        authorization: 'Bearer secret',
      },
    });
    await runWithRequestContext({ requestId: 'req-abcdef12', ip: '203.0.113.7', userAgent: null }, async () => {
      send(req, fakeResponse(200, { 'content-length': '512' }));
    });
    const [entry] = await stored();
    expect(entry).toMatchObject({
      requestId: 'req-abcdef12',
      method: 'PATCH',
      path: '/api/v1/users/22222222-2222-4222-8222-222222222222',
      route: '/api/v1/users/:id',
      statusCode: 200,
      ip: '203.0.113.7',
      userId: user.id,
      userAgent: 'Mozilla/5.0',
      origin: 'https://app.example.com',
      referer: 'https://app.example.com/users',
      requestBytes: 42,
      responseBytes: 512,
      query: null,
      headers: expect.objectContaining({ authorization: '[REDACTED]', 'user-agent': 'Mozilla/5.0' }),
    });
    expect(entry!.durationMs).toBeGreaterThanOrEqual(0);
    expect(Number.isInteger(entry!.durationMs)).toBe(true);
    expect(metrics.observeRequest).toHaveBeenCalledWith('PATCH', '/api/v1/users/:id', 200, expect.any(Number));
  });

  it('uses nulls and placeholders when data is missing', async () => {
    const { send, stored, metrics } = setup();
    send(fakeRequest({ path: '/nowhere', ip: undefined as unknown as string }), fakeResponse(404));
    const [entry] = await stored();
    expect(entry).toMatchObject({
      requestId: 'unknown',
      route: null,
      userId: null,
      userAgent: null,
      origin: null,
      referer: null,
      requestBytes: null,
      responseBytes: null,
      statusCode: 404,
    });
    expect(metrics.observeRequest).toHaveBeenCalledWith('GET', 'unmatched', 404, expect.any(Number));
  });

  it('prefixes the router base path to the route pattern', async () => {
    const { send, stored } = setup();
    send(fakeRequest({ baseUrl: '/api/v1', routePath: '/roles/:id' }));
    expect((await stored())[0]!.route).toBe('/api/v1/roles/:id');
  });

  it('ignores a user without a string id', async () => {
    const { send, stored } = setup();
    send(fakeRequest({ user: { id: 42 } }));
    send(fakeRequest({ user: null }));
    expect((await stored()).map((e) => e.userId)).toEqual([null, null]);
  });

  it('redacts sensitive query parameters and truncates values', async () => {
    const { send, stored } = setup();
    send(fakeRequest({ query: { page: '2', token: 't', apiKey: 'k', password: 'p', code: '123', sig: 'ok', signature: 's', q: 'x'.repeat(400) } }));
    const [entry] = await stored();
    expect(entry!.query).toMatchObject({
      page: '2',
      token: '[REDACTED]',
      apiKey: '[REDACTED]',
      password: '[REDACTED]',
      code: '[REDACTED]',
      sig: 'ok',
      signature: '[REDACTED]',
    });
    expect(entry!.query!.q).toHaveLength(256);
  });

  it.each(['/api/health', '/api/health/ready', '/docs', '/docs/openapi.json', '/docs-json', '/api/metrics'])(
    'skips %s in the log but still measures it',
    async (path) => {
      const { send, stored, metrics } = setup();
      send(fakeRequest({ path }));
      expect(await stored()).toEqual([]);
      expect(metrics.observeRequest).toHaveBeenCalledTimes(1);
    },
  );

  it.each(['/api/healthcheck', '/api/metrics/extra', '/documents', '/api/v1/docs'])('logs %s', async (path) => {
    const { send, stored } = setup();
    send(fakeRequest({ path }));
    expect(await stored()).toHaveLength(1);
  });

  it('records nothing before the response finishes', async () => {
    const { service, stored } = setup();
    service.middleware()(fakeRequest(), fakeResponse(), vi.fn());
    expect(await stored()).toEqual([]);
  });

  it('inserts in batches of 50', async () => {
    const { send, service, batches } = setup();
    for (let i = 0; i < 120; i++) send(fakeRequest());
    await service.flush();
    expect(batches.map((b) => b.length)).toEqual([50, 50, 20]);
  });

  it('shares one flush between concurrent callers', async () => {
    const { send, service, repository } = setup();
    for (let i = 0; i < 10; i++) send(fakeRequest());
    const first = service.flush();
    const second = service.flush();
    await Promise.all([first, second]);
    expect(repository.insert).toHaveBeenCalledTimes(1);
  });

  it('counts a failed batch as dropped and keeps the rest for the next flush', async () => {
    const { send, service, repository, metrics, batches } = setup();
    for (let i = 0; i < 70; i++) send(fakeRequest());
    repository.insert.mockRejectedValueOnce(new Error('db down'));
    await service.flush();
    expect(metrics.countDroppedAuditLogs).toHaveBeenCalledWith(50);
    expect(batches).toEqual([]);
    await service.flush();
    expect(batches.map((b) => b.length)).toEqual([20]);
    expect(metrics.countDroppedAuditLogs).toHaveBeenCalledTimes(1);
  });

  it('drops entries beyond the buffer limit and reports them', async () => {
    const { send, service, metrics, batches } = setup();
    for (let i = 0; i < 10_003; i++) send(fakeRequest());
    await service.flush();
    expect(batches.flat()).toHaveLength(10_000);
    expect(metrics.countDroppedAuditLogs).toHaveBeenCalledWith(3);
  });

  it('stores nothing when disabled but still logs to stdout', async () => {
    const { send, stored, repository } = setup({ AUDIT_LOG_ENABLED: false, AUDIT_LOG_STDOUT: true });
    send(fakeRequest());
    expect(await stored()).toEqual([]);
    expect(repository.insert).not.toHaveBeenCalled();
    expect(Logger.prototype.log).toHaveBeenCalledTimes(1);
  });

  it('writes a structured stdout line per request without headers, by severity', () => {
    const { send } = setup({ AUDIT_LOG_STDOUT: true });
    send(fakeRequest({ headers: { authorization: 'Bearer x' } }), fakeResponse(201));
    send(fakeRequest(), fakeResponse(403));
    send(fakeRequest(), fakeResponse(503));
    const line = vi.mocked(Logger.prototype.log).mock.calls[0]![0] as Record<string, unknown>;
    expect(line).toMatchObject({ event: 'http_request', statusCode: 201, method: 'GET' });
    expect(line).not.toHaveProperty('headers');
    expect(typeof line.createdAt).toBe('string');
    expect(Logger.prototype.warn).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 403 }));
    expect(Logger.prototype.error).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 503 }));
  });

  it('writes no stdout line when disabled', () => {
    const { send } = setup({ AUDIT_LOG_STDOUT: false });
    send(fakeRequest(), fakeResponse(500));
    expect(Logger.prototype.log).not.toHaveBeenCalled();
    expect(Logger.prototype.error).not.toHaveBeenCalled();
  });

  it('flushes on shutdown', async () => {
    const { send, service, batches } = setup();
    service.onModuleInit();
    send(fakeRequest());
    await service.onApplicationShutdown();
    expect(batches.flat()).toHaveLength(1);
  });

  it('flushes every second and leaves retention to AuditRetentionService', async () => {
    vi.useFakeTimers();
    const { send, service, repository } = setup();
    service.onModuleInit();
    send(fakeRequest());
    await vi.advanceTimersByTimeAsync(1_000);
    expect(repository.insert).toHaveBeenCalledTimes(1);
    expect(repository.delete).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2 * 60 * 60 * 1000);
    expect(repository.delete).not.toHaveBeenCalled();
    await service.onApplicationShutdown();
  });

  it('does not purge when retention is 0 (keep forever)', async () => {
    const { service, repository } = setup({ AUDIT_LOG_RETENTION_DAYS: 0 });
    await expect(service.purgeExpired()).resolves.toBe(0);
    expect(repository.find).not.toHaveBeenCalled();
  });

  it('purges with the number of days it is given instead of the environment value', async () => {
    const { service, repository } = setup({ AUDIT_LOG_RETENTION_DAYS: 365 });
    const now = new Date('2026-12-12T00:00:00Z');
    await service.purgeExpired(now, 120);
    const where = (repository.find.mock.calls[0]![0] as { where: { createdAt: { value: Date } } }).where;
    expect(where.createdAt.value.toISOString()).toBe('2026-08-14T00:00:00.000Z');
  });

  it('deletes rows older than the retention period', async () => {
    const { service, repository } = setup({ AUDIT_LOG_RETENTION_DAYS: 30 });
    const now = new Date('2026-12-12T00:00:00Z');
    await expect(service.purgeExpired(now)).resolves.toBe(2);
    const { where, order, take } = repository.find.mock.calls[0]![0] as {
      where: { createdAt: FindOperator<Date> };
      order: unknown;
      take: number;
    };
    expect(where.createdAt).toBeInstanceOf(FindOperator);
    expect(where.createdAt.type).toBe('lessThan');
    expect(where.createdAt.value).toEqual(new Date('2026-11-12T00:00:00Z'));
    expect(order).toEqual({ createdAt: 'ASC' });
    expect(take).toBe(1_000);
    expect(repository.delete).toHaveBeenCalledWith(['a', 'b']);
  });

  it('purges a backlog in bounded batches', async () => {
    const { service, repository } = setup();
    const full = Array.from({ length: 1_000 }, (_, i) => ({ id: `row-${i}` }));
    repository.find.mockResolvedValueOnce(full).mockResolvedValueOnce(full).mockResolvedValueOnce([{ id: 'last' }]);
    await expect(service.purgeExpired()).resolves.toBe(2_001);
    expect(repository.delete).toHaveBeenCalledTimes(3);
  });

  it('stops after a fixed number of batches per run', async () => {
    const { service, repository } = setup();
    const full = Array.from({ length: 1_000 }, (_, i) => ({ id: `row-${i}` }));
    repository.find.mockResolvedValue(full);
    await expect(service.purgeExpired()).resolves.toBe(100_000);
    expect(repository.find).toHaveBeenCalledTimes(100);
  });

  it('returns 0 and logs when the purge fails', async () => {
    const { service, repository } = setup();
    repository.delete.mockRejectedValueOnce(new Error('timeout'));
    await expect(service.purgeExpired()).resolves.toBe(0);
    expect(Logger.prototype.error).toHaveBeenCalled();
  });
});
