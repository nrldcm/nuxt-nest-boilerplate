import { randomUUID } from 'node:crypto';
import {
  bearer,
  createTestApp,
  createUser,
  STRONG_PASSWORD,
  type TestApp,
} from '../app.js';
import {
  adminId,
  adminToken,
  flushAuditLogs,
  userWithRole,
  waitFor,
  type TestUser,
} from './helpers.js';

interface LogEntry {
  id: string;
  requestId: string;
  method: string;
  path: string;
  route: string | null;
  statusCode: number;
  durationMs: number;
  ip: string;
  userId: string | null;
  userAgent: string | null;
  query: Record<string, string> | null;
  headers: Record<string, string> | null;
}

describe('audit', () => {
  let t: TestApp;
  let admin: string;
  let superAdminId: string;
  let auditor: TestUser;
  let plain: TestUser;

  beforeAll(async () => {
    t = await createTestApp();
    admin = await adminToken(t);
    superAdminId = await adminId(t, admin);
    auditor = await userWithRole(t, admin, 'auditor');
    plain = await userWithRole(t, admin, 'user');
  });
  afterAll(() => t.close());

  const trail = (token: string, query: Record<string, string | number> = {}) =>
    t.http().get('/api/v1/audit-trail').query(query).set(bearer(token));
  const logs = (token: string, query: Record<string, string | number> = {}) =>
    t.http().get('/api/v1/audit-logs').query(query).set(bearer(token));

  async function logFor(requestId: string): Promise<LogEntry> {
    return waitFor(async () => {
      await flushAuditLogs(t);
      const res = await logs(admin, { requestId }).expect(200);
      return res.body.items[0] as LogEntry | undefined;
    });
  }

  describe('audit trail', () => {
    it('records who changed what, with before and after values', async () => {
      const user = await createUser(t, admin, { lastName: 'Before' });
      await t
        .http()
        .patch(`/api/v1/users/${user.id}`)
        .set(bearer(admin))
        .send({ lastName: 'After' })
        .expect(200);

      const res = await trail(auditor.token, {
        resourceType: 'users',
        resourceId: user.id,
      }).expect(200);
      const actions = res.body.items.map((e: { action: string }) => e.action);
      expect(actions).toEqual(['users:update', 'users:create']);
      const [update, create] = res.body.items;
      expect(update).toMatchObject({
        actorId: superAdminId,
        outcome: 'success',
        details: { changed: { lastName: { from: 'Before', to: 'After' } } },
        requestId: expect.any(String),
        ip: expect.any(String),
      });
      expect(create.details).toMatchObject({
        email: user.email,
        roles: ['user'],
      });
      expect(JSON.stringify(res.body)).not.toContain(STRONG_PASSWORD);
    });

    it('never stores secrets', async () => {
      const res = await trail(admin, { limit: 100 }).expect(200);
      const text = JSON.stringify(res.body);
      expect(text).not.toContain(STRONG_PASSWORD);
      expect(text).not.toMatch(/scrypt|\$2[aby]\$/);
    });

    it('records sign-in failures and authorization denials', async () => {
      await t
        .http()
        .post('/api/v1/auth/login')
        .send({ email: plain.email, password: 'Wrong-Passw0rd!' })
        .expect(401);
      await t.http().get('/api/v1/roles').set(bearer(plain.token)).expect(403);

      const denied = await trail(auditor.token, {
        actorId: plain.id,
        outcome: 'denied',
      }).expect(200);
      const actions = denied.body.items.map(
        (e: { action: string }) => e.action,
      );
      expect(actions).toEqual(
        expect.arrayContaining(['auth:login', 'roles:read']),
      );
      const login = denied.body.items.find(
        (e: { action: string }) => e.action === 'auth:login',
      );
      expect(login.details).toMatchObject({ reason: 'wrong-password' });
      expect(JSON.stringify(login)).not.toContain('Wrong-Passw0rd!');
    });

    it('filters, paginates and fetches single entries', async () => {
      const page = await trail(auditor.token, {
        action: 'auth:login',
        limit: 2,
      }).expect(200);
      expect(page.body.items.length).toBeLessThanOrEqual(2);
      expect(
        page.body.items.every(
          (e: { action: string }) => e.action === 'auth:login',
        ),
      ).toBe(true);
      const from = new Date(Date.now() + 60_000).toISOString();
      const future = await trail(auditor.token, { from }).expect(200);
      expect(future.body.total).toBe(0);

      const entry = page.body.items[0];
      const single = await t
        .http()
        .get(`/api/v1/audit-trail/${entry.id}`)
        .set(bearer(auditor.token))
        .expect(200);
      expect(single.body).toEqual(entry);
      await t
        .http()
        .get(`/api/v1/audit-trail/${randomUUID()}`)
        .set(bearer(auditor.token))
        .expect(404);
      await trail(auditor.token, { outcome: 'maybe' }).expect(400);
    });

    it('is closed to plain users', async () => {
      await trail(plain.token).expect(403);
    });
  });

  describe('HTTP audit logs', () => {
    it('records each request with route, user, timing and redacted headers', async () => {
      const requestId = `e2e-${randomUUID()}`;
      const user = await createUser(t, admin);
      await t
        .http()
        .get(`/api/v1/users/${user.id}`)
        .set(bearer(admin))
        .set('X-Request-Id', requestId)
        .set('User-Agent', 'e2e-agent/1.0')
        .set('Cookie', 'session=secret-cookie')
        .expect(200);

      const entry = await logFor(requestId);
      expect(entry).toMatchObject({
        method: 'GET',
        path: `/api/v1/users/${user.id}`,
        route: '/api/v1/users/:id',
        statusCode: 200,
        userId: superAdminId,
        userAgent: 'e2e-agent/1.0',
      });
      expect(entry.durationMs).toBeGreaterThanOrEqual(0);
      expect(entry.ip).toBeTruthy();
      expect(entry.headers).toMatchObject({
        authorization: '[REDACTED]',
        cookie: '[REDACTED]',
        'user-agent': 'e2e-agent/1.0',
      });
      expect(JSON.stringify(entry)).not.toContain(admin);
      expect(JSON.stringify(entry)).not.toContain('secret-cookie');
    });

    it('records failures, anonymous calls and redacts sensitive query values', async () => {
      const requestId = `e2e-${randomUUID()}`;
      await t
        .http()
        .get('/api/v1/users')
        .query({ token: 'leaky-value' })
        .set(bearer(admin))
        .set('X-Request-Id', requestId)
        .expect(400);
      const entry = await logFor(requestId);
      expect(entry).toMatchObject({
        statusCode: 400,
        route: '/api/v1/users',
        query: { token: '[REDACTED]' },
      });

      const anonymousId = `e2e-${randomUUID()}`;
      await t
        .http()
        .get('/api/v1/does-not-exist')
        .set('X-Request-Id', anonymousId)
        .expect(404);
      const anonymous = await logFor(anonymousId);
      expect(anonymous).toMatchObject({
        statusCode: 404,
        route: null,
        userId: null,
      });
    });

    it('skips health checks', async () => {
      const requestId = `e2e-${randomUUID()}`;
      await t
        .http()
        .get('/api/health')
        .set('X-Request-Id', requestId)
        .expect(200);
      const marker = `e2e-${randomUUID()}`;
      await t
        .http()
        .get('/api/v1/auth/me')
        .set(bearer(admin))
        .set('X-Request-Id', marker)
        .expect(200);
      await logFor(marker);
      const res = await logs(admin, { requestId }).expect(200);
      expect(res.body.total).toBe(0);
    });

    it('filters by status class, method, path prefix, user and duration', async () => {
      const marker = `e2e-${randomUUID()}`;
      await t
        .http()
        .get('/api/v1/roles')
        .set(bearer(plain.token))
        .set('X-Request-Id', marker)
        .expect(403);
      await logFor(marker);

      const fourxx = await logs(admin, {
        statusClass: '4xx',
        limit: 100,
      }).expect(200);
      expect(fourxx.body.total).toBeGreaterThan(0);
      expect(
        fourxx.body.items.every(
          (e: LogEntry) => e.statusCode >= 400 && e.statusCode < 500,
        ),
      ).toBe(true);

      const mine = await logs(admin, {
        userId: plain.id,
        method: 'GET',
        path: '/api/v1/roles',
        statusCode: 403,
      }).expect(200);
      expect(mine.body.items.map((e: LogEntry) => e.requestId)).toContain(
        marker,
      );

      const wildcard = await logs(admin, { path: '/api/v1/%' }).expect(200);
      expect(wildcard.body.total).toBe(0);
      const slow = await logs(admin, { minDurationMs: 600_000 }).expect(200);
      expect(slow.body.total).toBe(0);
      await logs(admin, { statusClass: '6xx' }).expect(400);
      await logs(admin, { method: 'TRACE' }).expect(400);
    });

    it('fetches single entries', async () => {
      const marker = `e2e-${randomUUID()}`;
      await t
        .http()
        .get('/api/v1/auth/me')
        .set(bearer(admin))
        .set('X-Request-Id', marker)
        .expect(200);
      const entry = await logFor(marker);
      const single = await t
        .http()
        .get(`/api/v1/audit-logs/${entry.id}`)
        .set(bearer(auditor.token))
        .expect(200);
      expect(single.body.id).toBe(entry.id);
      await t
        .http()
        .get(`/api/v1/audit-logs/${randomUUID()}`)
        .set(bearer(auditor.token))
        .expect(404);
    });

    it('summarizes traffic consistently', async () => {
      const marker = `e2e-${randomUUID()}`;
      await t
        .http()
        .get('/api/v1/auth/me')
        .set(bearer(admin))
        .set('X-Request-Id', marker)
        .expect(200);
      await logFor(marker);

      const res = await t
        .http()
        .get('/api/v1/audit-logs/summary')
        .set(bearer(auditor.token))
        .expect(200);
      const summary = res.body;
      expect(summary.total).toBeGreaterThan(0);
      const sum = (items: { count: number }[]) =>
        items.reduce((acc, item) => acc + item.count, 0);
      expect(sum(summary.byStatusClass)).toBe(summary.total);
      expect(sum(summary.byStatusCode)).toBe(summary.total);
      expect(sum(summary.byMethod)).toBe(summary.total);
      expect(summary.byMethod.map((m: { key: string }) => m.key)).toContain(
        'GET',
      );
      expect(summary.errorRate).toBeGreaterThanOrEqual(0);
      expect(summary.errorRate).toBeLessThanOrEqual(1);
      expect(summary.averageDurationMs).toBeGreaterThanOrEqual(0);
      expect(summary.maxDurationMs).toBeGreaterThanOrEqual(
        summary.averageDurationMs,
      );
      expect(summary.topRoutes.length).toBeGreaterThan(0);
      expect(summary.topRoutes.length).toBeLessThanOrEqual(10);
      for (let i = 1; i < summary.topRoutes.length; i++) {
        expect(summary.topRoutes[i - 1].count).toBeGreaterThanOrEqual(
          summary.topRoutes[i].count,
        );
      }
      expect(
        new Date(summary.to).getTime() - new Date(summary.from).getTime(),
      ).toBe(24 * 60 * 60 * 1000);

      const scoped = await t
        .http()
        .get('/api/v1/audit-logs/summary')
        .query({ userId: plain.id })
        .set(bearer(auditor.token))
        .expect(200);
      expect(scoped.body.total).toBeLessThanOrEqual(summary.total);
      const empty = await t
        .http()
        .get('/api/v1/audit-logs/summary')
        .query({ from: '2000-01-01T00:00:00Z', to: '2000-01-02T00:00:00Z' })
        .set(bearer(auditor.token))
        .expect(200);
      expect(empty.body).toMatchObject({
        total: 0,
        errorRate: 0,
        averageDurationMs: 0,
        maxDurationMs: 0,
        topRoutes: [],
      });
    });

    it('is closed to plain users', async () => {
      await logs(plain.token).expect(403);
      await t
        .http()
        .get('/api/v1/audit-logs/summary')
        .set(bearer(plain.token))
        .expect(403);
    });
  });
});
