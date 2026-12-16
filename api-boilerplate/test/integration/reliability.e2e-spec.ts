import { randomUUID } from 'node:crypto';
import { ConflictException } from '@nestjs/common';
import { DataSource, In, Like } from 'typeorm';
import type * as AppHelpers from '../app.js';
import type { AuditLogEntity as AuditLogEntityType } from '../../dist/audit/entities/audit-log.entity.js';

process.env.LOGIN_MAX_ATTEMPTS = '50';

type Helpers = typeof AppHelpers;

const RUN = randomUUID().slice(0, 8);
const DAY = 24 * 60 * 60 * 1000;

describe(`reliability on ${process.env.DB_TYPE}`, () => {
  let h: Helpers;
  let t: AppHelpers.TestApp;
  let token: string;
  let dataSource: DataSource;
  let UserEntity: typeof import('../../dist/users/entities/user.entity.js').UserEntity;
  let AuditLogEntity: typeof import('../../dist/audit/entities/audit-log.entity.js').AuditLogEntity;
  let newId: () => string;

  function logRow(overrides: Partial<AuditLogEntityType>): AuditLogEntityType {
    return {
      id: newId(),
      requestId: `rel-${RUN}-${randomUUID().slice(0, 8)}`,
      method: 'GET',
      path: '/api/v1/rel',
      route: '/api/v1/rel',
      statusCode: 200,
      durationMs: 10,
      ip: '10.0.0.1',
      userId: null,
      userAgent: 'it',
      origin: null,
      referer: null,
      requestBytes: null,
      responseBytes: 12,
      query: { q: 'x' },
      headers: { accept: '*/*' },
      createdAt: new Date(),
      ...overrides,
    };
  }

  beforeAll(async () => {
    h = await import('../app.js');
    ({ UserEntity } = await import('../../dist/users/entities/user.entity.js'));
    ({ AuditLogEntity } = await import('../../dist/audit/entities/audit-log.entity.js'));
    ({ newId } = await import('../../dist/database/columns.js'));
    t = await h.createTestApp();
    dataSource = t.app.get(DataSource);
    token = (await h.login(t, h.ADMIN.email, h.ADMIN.password)).accessToken;
  });

  afterAll(async () => {
    if (!t) return;
    await dataSource.getRepository(AuditLogEntity).delete({ requestId: Like(`rel-${RUN}-%`) });
    await t.close();
  });

  describe('optimistic locking', () => {
    it('lets exactly one of two writes based on the same version land', async () => {
      const { UsersService } = await import('../../dist/users/users.service.js');
      const created = await h.createUser(t, token);
      const users = dataSource.getRepository(UserEntity);
      const stale = await users.findOneByOrFail({ id: created.id });
      const service = t.app.get(UsersService) as unknown as {
        versionedUpdate: (manager: unknown, target: unknown, changes: Record<string, unknown>) => Promise<void>;
      };

      const results = await Promise.allSettled(
        ['Alpha', 'Bravo'].map((firstName) =>
          dataSource.transaction((manager) => service.versionedUpdate(manager, stale, { firstName })),
        ),
      );
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const rejected = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
      expect(rejected.reason).toBeInstanceOf(ConflictException);

      const after = await users.findOneByOrFail({ id: created.id });
      expect(after.rowVersion).toBe(stale.rowVersion + 1);
      expect(['Alpha', 'Bravo']).toContain(after.firstName);
    });

    it('never loses an update under concurrent PATCH requests', async () => {
      const created = await h.createUser(t, token);
      const before = await dataSource.getRepository(UserEntity).findOneByOrFail({ id: created.id });
      const responses = await Promise.all(
        Array.from({ length: 8 }, (_, i) =>
          t
            .http()
            .patch(`/api/v1/users/${created.id}`)
            .set(h.bearer(token))
            .send({ firstName: `Name${i}` }),
        ),
      );
      const statuses = responses.map((r) => r.status);
      expect(statuses.every((s) => s === 200 || s === 409)).toBe(true);
      const succeeded = statuses.filter((s) => s === 200).length;
      expect(succeeded).toBeGreaterThanOrEqual(1);
      const after = await dataSource.getRepository(UserEntity).findOneByOrFail({ id: created.id });
      expect(after.rowVersion).toBe(before.rowVersion + succeeded);
    });
  });

  describe('login lockout counter', () => {
    it('counts parallel failures atomically and locks at the limit', async () => {
      const created = await h.createUser(t, token);
      const users = dataSource.getRepository(UserEntity);
      const attempt = () =>
        t.http().post('/api/v1/auth/login').send({ email: created.email, password: 'Wrong-Passw0rd!!' });

      const first = await Promise.all(Array.from({ length: 20 }, attempt));
      expect(first.every((r) => r.status === 401)).toBe(true);
      let row = await users.findOneByOrFail({ id: created.id });
      expect(row.failedLoginCount).toBe(20);
      expect(row.lockedUntil).toBeNull();

      await Promise.all(Array.from({ length: 30 }, attempt));
      row = await users.findOneByOrFail({ id: created.id });
      expect(row.failedLoginCount).toBe(50);
      expect(row.lockedUntil!.getTime()).toBeGreaterThan(Date.now());

      const locked = await t.http().post('/api/v1/auth/login').send({ email: created.email, password: created.password });
      expect(locked.status).toBe(401);
      expect((await users.findOneByOrFail({ id: created.id })).failedLoginCount).toBe(50);
    });
  });

  describe('HTTP audit log storage', () => {
    it('stores a flush of 230 rows in batches on this dialect', async () => {
      const { RequestAuditService } = await import('../../dist/audit/request-audit.service.js');
      const service = t.app.get(RequestAuditService) as unknown as { buffer: AuditLogEntityType[]; flush: () => Promise<void> };
      await service.flush();
      const marker = `rel-${RUN}-batch`;
      const rows = Array.from({ length: 230 }, (_, i) => logRow({ requestId: `${marker}-${i}`, path: `/api/v1/rel/${i}` }));
      service.buffer.push(...rows);
      await service.flush();
      expect(service.buffer).toHaveLength(0);

      const stored = await dataSource.getRepository(AuditLogEntity).findBy({ requestId: Like(`${marker}-%`) });
      expect(stored).toHaveLength(230);
      const sample = stored.find((r) => r.requestId === `${marker}-7`)!;
      expect(sample.path).toBe('/api/v1/rel/7');
      expect(sample.query).toEqual({ q: 'x' });
      expect(sample.headers).toEqual({ accept: '*/*' });
    });

    it('records real requests with route pattern, user and redacted headers', async () => {
      const { RequestAuditService } = await import('../../dist/audit/request-audit.service.js');
      const created = await h.createUser(t, token);
      const requestId = `rel-${RUN}-live`;
      await t
        .http()
        .get(`/api/v1/users/${created.id}`)
        .set(h.bearer(token))
        .set('X-Request-Id', requestId)
        .set('Cookie', 'session=secret')
        .expect(200);
      await (t.app.get(RequestAuditService) as unknown as { flush: () => Promise<void> }).flush();
      const row = await dataSource.getRepository(AuditLogEntity).findOneByOrFail({ requestId });
      expect(row.route).toBe('/api/v1/users/:id');
      expect(row.path).toBe(`/api/v1/users/${created.id}`);
      expect(row.statusCode).toBe(200);
      expect(row.userId).toMatch(/^[0-9a-f-]{36}$/);
      expect(row.headers!.authorization).toBe('[REDACTED]');
      expect(row.headers!.cookie).toBe('[REDACTED]');
    });

    it('purges only rows older than the retention period', async () => {
      const { RequestAuditService } = await import('../../dist/audit/request-audit.service.js');
      const service = t.app.get(RequestAuditService) as unknown as { purgeExpired: (now?: Date) => Promise<number> };
      const repository = dataSource.getRepository(AuditLogEntity);
      const now = new Date();
      const old = [logRow({ createdAt: new Date(now.getTime() - 91 * DAY) }), logRow({ createdAt: new Date(now.getTime() - 400 * DAY) })];
      const recent = [logRow({ createdAt: new Date(now.getTime() - 89 * DAY) }), logRow({ createdAt: now })];
      await repository.insert([...old, ...recent].map((r) => ({ ...r })));

      const purged = await service.purgeExpired(now);
      expect(purged).toBeGreaterThanOrEqual(2);
      const left = await repository.findBy({ id: In([...old, ...recent].map((r) => r.id)) });
      expect(left.map((r) => r.id).sort()).toEqual(recent.map((r) => r.id).sort());
    });
  });

  describe('audit log summary SQL', () => {
    it('aggregates totals, classes, methods, latency and top routes', async () => {
      const userId = randomUUID();
      const repository = dataSource.getRepository(AuditLogEntity);
      const rows = [
        ...Array.from({ length: 6 }, (_, i) => logRow({ userId, route: '/api/v1/a', method: 'GET', statusCode: 200, durationMs: 10 + i })),
        ...Array.from({ length: 3 }, () => logRow({ userId, route: '/api/v1/b', method: 'POST', statusCode: 201, durationMs: 40 })),
        logRow({ userId, route: '/api/v1/b', method: 'POST', statusCode: 409, durationMs: 41 }),
        logRow({ userId, route: '/api/v1/c', method: 'DELETE', statusCode: 500, durationMs: 1000 }),
        logRow({ userId, route: null, method: 'GET', statusCode: 404, durationMs: 1 }),
      ];
      await repository.insert(rows.map((r) => ({ ...r })));

      const from = new Date(Date.now() - 60_000).toISOString();
      const to = new Date(Date.now() + 60_000).toISOString();
      const res = await t
        .http()
        .get('/api/v1/audit-logs/summary')
        .query({ userId, from, to })
        .set(h.bearer(token))
        .expect(200);
      const body = res.body;
      expect(body.total).toBe(12);
      expect(body.maxDurationMs).toBe(1000);
      const sum = rows.reduce((acc, r) => acc + r.durationMs, 0);
      expect(body.averageDurationMs).toBeCloseTo(sum / 12, 1);
      expect(body.errorRate).toBeCloseTo(1 / 12, 5);
      expect(body.byStatusClass).toEqual([
        { key: '2xx', count: 9 },
        { key: '4xx', count: 2 },
        { key: '5xx', count: 1 },
      ]);
      expect(body.byMethod).toEqual([
        { key: 'GET', count: 7 },
        { key: 'POST', count: 4 },
        { key: 'DELETE', count: 1 },
      ]);
      expect(body.topRoutes.map((r: { method: string; route: string; count: number }) => [r.method, r.route, r.count])).toEqual([
        ['GET', '/api/v1/a', 6],
        ['POST', '/api/v1/b', 4],
        ['DELETE', '/api/v1/c', 1],
      ]);
      expect(body.topRoutes[0].averageDurationMs).toBeCloseTo(12.5, 1);
    });

    it('filters the log list by status class, path prefix and minimum duration', async () => {
      const userId = randomUUID();
      const repository = dataSource.getRepository(AuditLogEntity);
      await repository.insert(
        [
          logRow({ userId, path: '/api/v1/users/1', statusCode: 503, durationMs: 900 }),
          logRow({ userId, path: '/api/v1/users_x/2', statusCode: 502, durationMs: 50 }),
          logRow({ userId, path: '/api/v1/roles/3', statusCode: 500, durationMs: 950 }),
          logRow({ userId, path: '/api/v1/users/4', statusCode: 200, durationMs: 999 }),
        ].map((r) => ({ ...r })),
      );
      const res = await t
        .http()
        .get('/api/v1/audit-logs')
        .query({ userId, statusClass: '5xx', path: '/api/v1/users_', minDurationMs: 40 })
        .set(h.bearer(token))
        .expect(200);
      expect(res.body.items.map((r: { path: string }) => r.path)).toEqual(['/api/v1/users_x/2']);
      const wide = await t
        .http()
        .get('/api/v1/audit-logs')
        .query({ userId, statusClass: '5xx', minDurationMs: 800 })
        .set(h.bearer(token))
        .expect(200);
      expect(wide.body.total).toBe(2);
    });
  });

  describe('AuthUserLoader', () => {
    it('loads the user with the right role ids in one query', async () => {
      const { AuthUserLoader } = await import('../../dist/auth/auth-user.loader.js');
      const auditor = await h.roleId(t, token, 'auditor');
      const plain = await h.roleId(t, token, 'user');
      const created = await h.createUser(t, token, { department: 'finance', roleIds: [auditor, plain] });
      const loader = t.app.get(AuthUserLoader);

      const loaded = await loader.load(created.id, true);
      expect(loaded).not.toBeNull();
      expect(loaded!.user.roles.map((r) => r.id).sort()).toEqual([auditor, plain].sort());
      expect(loaded!.user.level).toBe(300);
      expect(loaded!.user.department).toBe('finance');
      expect(loaded!.user.mfa).toBe(true);
      expect(loaded!.user.isSuperAdmin).toBe(false);
      expect(loaded!.user.grants.some((g) => g.permission === 'audit-logs:read' && g.role === 'auditor')).toBe(true);

      const noRoles = await h.createUser(t, token);
      await t.http().put(`/api/v1/users/${noRoles.id}/roles`).set(h.bearer(token)).send({ roleIds: [] }).expect(200);
      const bare = await loader.load(noRoles.id);
      expect(bare!.user.roles).toEqual([]);
      expect(bare!.user.level).toBe(0);
    });

    it('returns null for a soft-deleted user', async () => {
      const { AuthUserLoader } = await import('../../dist/auth/auth-user.loader.js');
      const created = await h.createUser(t, token);
      await t.http().delete(`/api/v1/users/${created.id}`).set(h.bearer(token)).expect(204);
      expect(await t.app.get(AuthUserLoader).load(created.id)).toBeNull();
      expect(await t.app.get(AuthUserLoader).load(randomUUID())).toBeNull();
    });
  });
});
