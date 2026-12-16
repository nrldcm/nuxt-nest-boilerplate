import { NotFoundException } from '@nestjs/common';
import type { Repository } from 'typeorm';
import { AccessControlService } from '../access-control/access-control.service.js';
import type { PolicyStore } from '../access-control/policy-store.service.js';
import type { AuditService } from './audit.service.js';
import type { SettingsService } from '../settings/settings.service.js';
import type { AuthUser, Grant } from '../auth/auth-user.js';
import {
  AuditLogsController,
  AuditLogsQueryService,
  auditLogsSummaryQuerySchema,
  auditLogsSummarySchema,
  listAuditLogsQuerySchema,
} from './audit-logs.controller.js';
import type { AuditLogEntity } from './entities/audit-log.entity.js';
import { primaryReadReplica } from '../database/read-replica.testing.js';
import type { RuntimeConfigService } from '../system/runtime-config.service.js';

type Call = [string, ...unknown[]];

class FakeQueryBuilder {
  calls: Call[] = [];
  constructor(private readonly respond: (qb: FakeQueryBuilder, terminal: string) => unknown) {}

  private chain(name: string, args: unknown[]) {
    this.calls.push([name, ...args]);
    return this;
  }

  andWhere(...args: unknown[]) { return this.chain('andWhere', args); }
  select(...args: unknown[]) { return this.chain('select', args); }
  addSelect(...args: unknown[]) { return this.chain('addSelect', args); }
  groupBy(...args: unknown[]) { return this.chain('groupBy', args); }
  addGroupBy(...args: unknown[]) { return this.chain('addGroupBy', args); }
  orderBy(...args: unknown[]) { return this.chain('orderBy', args); }
  addOrderBy(...args: unknown[]) { return this.chain('addOrderBy', args); }
  skip(...args: unknown[]) { return this.chain('skip', args); }
  take(...args: unknown[]) { return this.chain('take', args); }
  limit(...args: unknown[]) { return this.chain('limit', args); }
  escape(name: string) { return `"${name}"`; }
  async getManyAndCount() { return this.respond(this, 'getManyAndCount'); }
  async getOne() { return this.respond(this, 'getOne'); }
  async getRawOne() { return this.respond(this, 'getRawOne'); }
  async getRawMany() { return this.respond(this, 'getRawMany'); }

  where(): Record<string, unknown> {
    return Object.assign({}, ...this.calls.filter((c) => c[0] === 'andWhere').map((c) => c[2] ?? {}));
  }

  sql(): string[] {
    return this.calls.filter((c) => c[0] === 'andWhere').map((c) => c[1] as string);
  }

  selected(): unknown[] {
    return this.calls.filter((c) => c[0] === 'select' || c[0] === 'addSelect').map((c) => c[1]);
  }
}

function grant(permission: string, condition: Grant['condition'] = null): Grant {
  return { permission, condition, fields: null, role: 'test' };
}

function actor(grants: Grant[]): AuthUser {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    email: 'a@example.com',
    firstName: 'A',
    lastName: 'B',
    department: null,
    status: 'active',
    roles: [],
    level: 300,
    isSuperAdmin: false,
    grants,
    mfa: false,
  };
}

const AUDITOR = actor([grant('audit-logs:read')]);

function row(overrides: Partial<AuditLogEntity> = {}): AuditLogEntity {
  return {
    id: '22222222-2222-4222-8222-222222222222',
    requestId: 'req-1',
    method: 'GET',
    path: '/api/v1/users',
    route: '/api/v1/users',
    statusCode: 200,
    durationMs: 12,
    ip: '10.0.0.1',
    userId: null,
    userAgent: null,
    origin: null,
    referer: null,
    requestBytes: null,
    responseBytes: 100,
    query: null,
    headers: { accept: '*/*' },
    createdAt: new Date('2026-12-01T10:00:00.000Z'),
    ...overrides,
  };
}

function setup(respond: (qb: FakeQueryBuilder, terminal: string) => unknown) {
  const builders: FakeQueryBuilder[] = [];
  const repository = {
    createQueryBuilder: () => {
      const qb = new FakeQueryBuilder(respond);
      builders.push(qb);
      return qb;
    },
  };
  const audit = { record: async () => undefined } as unknown as AuditService;
  const store = { active: async () => [] } as unknown as PolicyStore;
  const service = new AuditLogsQueryService(
    repository as unknown as Repository<AuditLogEntity>,
    new AccessControlService(store, audit, { scheduleTimeZone: () => 'Asia/Manila' } as unknown as RuntimeConfigService),
    primaryReadReplica({ getRepository: () => repository }),
  );
  return { service, builders };
}

describe('audit log query schemas', () => {
  it('parses filters', () => {
    expect(
      listAuditLogsQuerySchema.parse({ method: 'GET', statusCode: '404', statusClass: '4xx', minDurationMs: '250', path: ' /api/v1 ' }),
    ).toEqual({ page: 1, limit: 20, method: 'GET', statusCode: 404, statusClass: '4xx', minDurationMs: 250, path: '/api/v1' });
  });

  it.each([
    { method: 'get' },
    { method: 'TRACE' },
    { statusCode: '99' },
    { statusCode: '600' },
    { statusClass: '6xx' },
    { minDurationMs: '-1' },
    { from: 'yesterday' },
    { userId: 'nope' },
    { path: '' },
    { unknown: 'x' },
  ])('rejects %o', (query) => {
    expect(listAuditLogsQuerySchema.safeParse(query).success).toBe(false);
  });

  it('accepts ISO timestamps with offsets and rejects unknown summary keys', () => {
    expect(auditLogsSummaryQuerySchema.safeParse({ from: '2026-12-01T00:00:00+08:00', to: '2026-12-02T00:00:00Z' }).success).toBe(true);
    expect(auditLogsSummaryQuerySchema.safeParse({ page: '1' }).success).toBe(false);
  });
});

describe('AuditLogsQueryService', () => {
  describe('list', () => {
    it('applies every filter with bound parameters', async () => {
      const { service, builders } = setup(() => [[row()], 1]);
      const query = listAuditLogsQuerySchema.parse({
        page: '3',
        limit: '10',
        from: '2026-12-01T00:00:00Z',
        to: '2026-12-02T00:00:00Z',
        userId: '33333333-3333-4333-8333-333333333333',
        method: 'POST',
        statusCode: '201',
        statusClass: '2xx',
        path: '/api/v1/us_ers%',
        route: '/api/v1/users',
        ip: '10.0.0.1',
        requestId: 'req-1',
        minDurationMs: '100',
      });
      const page = await service.list(AUDITOR, query);
      const qb = builders[0]!;
      expect(qb.where()).toEqual({
        from: new Date('2026-12-01T00:00:00Z'),
        to: new Date('2026-12-02T00:00:00Z'),
        userId: '33333333-3333-4333-8333-333333333333',
        method: 'POST',
        statusCode: 201,
        statusLow: 200,
        statusHigh: 300,
        path: '/api/v1/us!_ers!%%',
        route: '/api/v1/users',
        ip: '10.0.0.1',
        requestId: 'req-1',
        minDuration: 100,
      });
      expect(qb.sql()).toContain("l.path LIKE :path ESCAPE '!'");
      expect(qb.calls).toContainEqual(['skip', 20]);
      expect(qb.calls).toContainEqual(['take', 10]);
      expect(qb.calls).toContainEqual(['orderBy', 'l.createdAt', 'DESC']);
      expect(page).toEqual({ items: [{ ...row(), createdAt: '2026-12-01T10:00:00.000Z' }], page: 3, limit: 10, total: 1, totalPages: 1 });
    });

    it.each([
      ['1xx', 100, 200],
      ['3xx', 300, 400],
      ['5xx', 500, 600],
    ] as const)('maps status class %s to [%i, %i)', async (statusClass, low, high) => {
      const { service, builders } = setup(() => [[], 0]);
      await service.list(AUDITOR, listAuditLogsQuerySchema.parse({ statusClass }));
      expect(builders[0]!.where()).toEqual({ statusLow: low, statusHigh: high });
    });

    it('returns no rows without audit-logs:read', async () => {
      const { service, builders } = setup(() => [[], 0]);
      await service.list(actor([]), listAuditLogsQuerySchema.parse({}));
      expect(builders[0]!.sql()).toContain('1=0');
    });

    it('restricts conditional readers to the matching rows', async () => {
      const own = actor([grant('audit-logs:read', { attr: 'resource.userId', op: 'eq', value: { ref: 'subject.id' } })]);
      const { service, builders } = setup(() => [[], 0]);
      await service.list(own, listAuditLogsQuerySchema.parse({}));
      const [scopeSql] = builders[0]!.sql();
      expect(scopeSql).toContain('"user_id"');
      expect(Object.values(builders[0]!.where())).toContain(own.id);
    });
  });

  describe('get', () => {
    it('returns a visible entry', async () => {
      const { service, builders } = setup(() => row());
      await expect(service.get(AUDITOR, row().id)).resolves.toMatchObject({ id: row().id, createdAt: '2026-12-01T10:00:00.000Z' });
      expect(builders[0]!.where()).toEqual({ id: row().id });
    });

    it('answers 404 when missing or out of scope', async () => {
      const { service } = setup(() => null);
      await expect(service.get(AUDITOR, row().id)).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('summary', () => {
    const respond = (qb: FakeQueryBuilder) => {
      if (qb.selected().includes('l.route')) {
        return [
          { method: 'GET', route: '/api/v1/users', hits: '60', average: '10.004' },
          { method: 'POST', route: '/api/v1/auth/login', hits: 25, average: 120.5 },
        ];
      }
      return [
        { method: 'GET', status: 200, hits: '60', duration: '600.5', max: 300 },
        { method: 'GET', status: '201', hits: 5, duration: 50, max: 40 },
        { method: 'GET', status: 404, hits: '10', duration: '84.06', max: 90 },
        { method: 'POST', status: 200, hits: '20', duration: '400', max: 950 },
        { method: 'POST', status: 500, hits: '4', duration: 80, max: 60 },
        { method: 'POST', status: 503, hits: '1', duration: 20, max: 20 },
      ];
    };

    it('aggregates totals, status classes, methods and top routes', async () => {
      const { service, builders } = setup(respond);
      const summary = await service.summary(AUDITOR, { from: '2026-12-01T00:00:00Z', to: '2026-12-02T00:00:00Z' });
      expect(summary).toEqual({
        from: '2026-12-01T00:00:00.000Z',
        to: '2026-12-02T00:00:00.000Z',
        total: 100,
        errorRate: 0.05,
        averageDurationMs: 12.35,
        maxDurationMs: 950,
        byStatusClass: [
          { key: '2xx', count: 85 },
          { key: '4xx', count: 10 },
          { key: '5xx', count: 5 },
        ],
        byStatusCode: [
          { key: '200', count: 80 },
          { key: '404', count: 10 },
          { key: '201', count: 5 },
          { key: '500', count: 4 },
          { key: '503', count: 1 },
        ],
        byMethod: [
          { key: 'GET', count: 75 },
          { key: 'POST', count: 25 },
        ],
        topRoutes: [
          { method: 'GET', route: '/api/v1/users', count: 60, averageDurationMs: 10 },
          { method: 'POST', route: '/api/v1/auth/login', count: 25, averageDurationMs: 120.5 },
        ],
      });
      expect(auditLogsSummarySchema.safeParse(summary).success).toBe(true);
      expect(builders).toHaveLength(2);
      for (const qb of builders) {
        expect(qb.where()).toMatchObject({ from: new Date('2026-12-01T00:00:00Z'), to: new Date('2026-12-02T00:00:00Z') });
      }
      const routes = builders.find((qb) => qb.selected().includes('l.route'))!;
      expect(routes.calls).toContainEqual(['limit', 10]);
      expect(routes.sql()).toContain('l.route IS NOT NULL');
    });

    it('defaults to the last 24 hours and filters by user', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-12-12T12:00:00Z'));
      try {
        const { service, builders } = setup(respond);
        const summary = await service.summary(AUDITOR, { userId: '44444444-4444-4444-8444-444444444444' });
        expect(summary.from).toBe('2026-12-11T12:00:00.000Z');
        expect(summary.to).toBe('2026-12-12T12:00:00.000Z');
        expect(builders.every((qb) => qb.where().userId === '44444444-4444-4444-8444-444444444444')).toBe(true);
      } finally {
        vi.useRealTimers();
      }
    });

    it('handles an empty window', async () => {
      const { service } = setup((_, terminal) => (terminal === 'getRawOne' ? { total: 0, average: null, max: null } : []));
      await expect(service.summary(AUDITOR, {})).resolves.toMatchObject({
        total: 0,
        errorRate: 0,
        averageDurationMs: 0,
        maxDurationMs: 0,
        byStatusClass: [],
        byStatusCode: [],
        byMethod: [],
        topRoutes: [],
      });
    });
  });
});

describe('AuditLogsController', () => {
  it('delegates to the query service', async () => {
    const logs = { list: vi.fn(async () => 'list'), summary: vi.fn(async () => 'summary'), get: vi.fn(async () => 'get') };
    const settings = { retention: vi.fn(async () => ({ auditTrailDays: 365, auditLogsDays: 120 })) };
    const controller = new AuditLogsController(logs as unknown as AuditLogsQueryService, settings as unknown as SettingsService);
    const query = listAuditLogsQuerySchema.parse({});
    await expect(controller.retention()).resolves.toEqual({ days: 120 });
    await expect(controller.list(AUDITOR, query)).resolves.toBe('list');
    await expect(controller.summary(AUDITOR, {})).resolves.toBe('summary');
    await expect(controller.get(AUDITOR, 'id')).resolves.toBe('get');
    expect(logs.list).toHaveBeenCalledWith(AUDITOR, query);
    expect(logs.get).toHaveBeenCalledWith(AUDITOR, 'id');
  });
});
