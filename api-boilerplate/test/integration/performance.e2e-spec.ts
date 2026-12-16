import { appendFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { DataSource, Like } from 'typeorm';
import { ADMIN, bearer, createTestApp, login, roleId, type TestApp } from '../app.js';
import { AuthUserLoader } from '../../dist/auth/auth-user.loader.js';
import type { AuthUser } from '../../dist/auth/auth-user.js';
import { AuditLogEntity } from '../../dist/audit/entities/audit-log.entity.js';
import { RequestAuditService } from '../../dist/audit/request-audit.service.js';
import { newId } from '../../dist/database/columns.js';
import { UserEntity } from '../../dist/users/entities/user.entity.js';
import { listUsersQuerySchema } from '../../dist/users/users.schemas.js';
import { UsersService } from '../../dist/users/users.service.js';
import { insertChunked, timed } from './db.js';

const RUN = randomUUID().slice(0, 8);
const USERS = 5_000;
const LOGS = 20_000;
const DEPARTMENTS = 20;
const BOUND_MS = 1_500;
const SAMPLES = 5;

async function median(fn: () => Promise<unknown>): Promise<number> {
  await fn();
  const times: number[] = [];
  for (let i = 0; i < SAMPLES; i++) times.push((await timed(fn)).ms);
  times.sort((a, b) => a - b);
  return times[Math.floor(times.length / 2)]!;
}

describe(`performance on ${process.env.DB_TYPE}`, () => {
  let t: TestApp;
  let token: string;
  let dataSource: DataSource;
  const timings: Record<string, number> = {};
  let sampleUserId: string;

  beforeAll(async () => {
    t = await createTestApp();
    dataSource = t.app.get(DataSource);
    token = (await login(t, ADMIN.email, ADMIN.password)).accessToken;
    const userRole = await roleId(t, token, 'user');
    const auditorRole = await roleId(t, token, 'auditor');

    const now = Date.now();
    const users = Array.from({ length: USERS }, (_, i) => ({
      id: newId(),
      email: `perf.${RUN}.${i}@example.com`,
      passwordHash: 'x',
      firstName: `Perf${i}`,
      lastName: `Load${i % 500}`,
      department: `perf${i % DEPARTMENTS}`,
      status: i % 10 === 0 ? 'suspended' : 'active',
      failedLoginCount: 0,
      lockedUntil: null,
      lastLoginAt: null,
      passwordChangedAt: null,
      sessionsValidAfter: null,
      createdById: null,
      createdAt: new Date(now - i * 1000),
      updatedAt: new Date(now - i * 1000),
      rowVersion: 1,
    })) as unknown as UserEntity[];
    timings.insertUsers = (await timed(() => insertChunked(dataSource.getRepository(UserEntity), users))).ms;

    const links = users.flatMap((u, i) => (i % 5 === 0 ? [[u.id, userRole], [u.id, auditorRole]] : [[u.id, userRole]]));
    timings.insertUserRoles = (
      await timed(async () => {
        for (let i = 0; i < links.length; i += 1000) {
          await dataSource
            .createQueryBuilder()
            .insert()
            .into('user_roles', ['user_id', 'role_id'])
            .values(links.slice(i, i + 1000).map(([user_id, role_id]) => ({ user_id, role_id })))
            .execute();
        }
      })
    ).ms;
    sampleUserId = users[0]!.id;

    const methods = ['GET', 'GET', 'GET', 'POST', 'PATCH', 'DELETE'];
    const statuses = [200, 200, 200, 201, 204, 400, 401, 403, 404, 500];
    const logs: AuditLogEntity[] = Array.from({ length: LOGS }, (_, i) => ({
      id: newId(),
      requestId: `perf-${RUN}-${i}`,
      method: methods[i % methods.length]!,
      path: `/api/v1/users/${i}`,
      route: `/api/v1/route${i % 25}`,
      statusCode: statuses[i % statuses.length]!,
      durationMs: (i * 7) % 900,
      ip: `10.0.${i % 250}.${i % 200}`,
      userId: users[i % USERS]!.id,
      userAgent: 'perf',
      origin: null,
      referer: null,
      requestBytes: null,
      responseBytes: 100,
      query: null,
      headers: { accept: 'application/json' },
      createdAt: new Date(now - (i % 86_000) * 1000),
    }));
    timings.insertAuditLogs = (await timed(() => insertChunked(dataSource.getRepository(AuditLogEntity), logs))).ms;
  }, 600_000);

  afterAll(async () => {
    if (!t) return;
    await t.app.get(RequestAuditService).flush();
    await dataSource.getRepository(AuditLogEntity).delete({ requestId: Like(`perf-${RUN}-%`) });
    await dataSource.getRepository(UserEntity).delete({ email: Like(`perf.${RUN}.%`) });
    const line = `[perf ${process.env.DB_TYPE}] ${JSON.stringify(timings)}
`;
    process.stderr.write(line);
    if (process.env.PERF_OUT) appendFileSync(process.env.PERF_OUT, line);
    await t.close();
  }, 600_000);

  it('lists users as an admin (unrestricted scope) quickly', async () => {
    timings.apiUsersPage = await median(() => t.http().get('/api/v1/users').query({ limit: 50 }).set(bearer(token)).expect(200));
    timings.apiUsersSearch = await median(() =>
      t.http().get('/api/v1/users').query({ limit: 50, search: `load42` }).set(bearer(token)).expect(200),
    );
    timings.apiUsersDeepPage = await median(() =>
      t.http().get('/api/v1/users').query({ limit: 100, page: 40, sort: 'lastName', order: 'asc' }).set(bearer(token)).expect(200),
    );
    expect(Math.max(timings.apiUsersPage, timings.apiUsersSearch, timings.apiUsersDeepPage)).toBeLessThan(BOUND_MS);
  });

  it('lists users under an ABAC department scope quickly and correctly', async () => {
    const service = t.app.get(UsersService);
    const manager: AuthUser = {
      id: randomUUID(),
      email: 'perf.manager@example.com',
      firstName: 'Perf',
      lastName: 'Manager',
      department: 'perf7',
      status: 'active',
      roles: [{ id: randomUUID(), name: 'manager', level: 200 }],
      level: 200,
      isSuperAdmin: false,
      grants: [
        {
          permission: 'users:read',
          condition: { attr: 'resource.department', op: 'eq', value: { ref: 'subject.department' } },
          fields: null,
          role: 'manager',
        },
      ],
      mfa: false,
    };
    const query = listUsersQuerySchema.parse({ limit: '50' });
    const page = await service.list(manager, query);
    expect(page.total).toBe(USERS / DEPARTMENTS);
    expect(page.items.every((u) => u.department === 'perf7')).toBe(true);
    timings.scopedUsersPage = await median(() => service.list(manager, query));
    expect(timings.scopedUsersPage).toBeLessThan(BOUND_MS);
  });

  it('builds the signed-in user (AuthUserLoader) quickly', async () => {
    const loader = t.app.get(AuthUserLoader);
    const loaded = await loader.load(sampleUserId);
    expect(loaded!.user.roles.map((r) => r.name).sort()).toEqual(['auditor', 'user']);
    timings.authUserLoad = await median(() => loader.load(sampleUserId));
    timings.authenticatedMe = await median(() => t.http().get('/api/v1/auth/me').set(bearer(token)).expect(200));
    expect(timings.authUserLoad).toBeLessThan(BOUND_MS);
  });

  it('searches and summarizes audit logs quickly', async () => {
    timings.apiLogsPage = await median(() => t.http().get('/api/v1/audit-logs').query({ limit: 50 }).set(bearer(token)).expect(200));
    timings.apiLogs5xx = await median(() =>
      t.http().get('/api/v1/audit-logs').query({ limit: 50, statusClass: '5xx' }).set(bearer(token)).expect(200),
    );
    timings.apiLogsByUser = await median(() =>
      t.http().get('/api/v1/audit-logs').query({ limit: 50, userId: sampleUserId }).set(bearer(token)).expect(200),
    );
    timings.apiLogsSummary = await median(() => t.http().get('/api/v1/audit-logs/summary').set(bearer(token)).expect(200));
    const summary = await t.http().get('/api/v1/audit-logs/summary').set(bearer(token)).expect(200);
    expect(summary.body.total).toBeGreaterThanOrEqual(LOGS);
    expect(summary.body.topRoutes).toHaveLength(10);
    expect(
      Math.max(timings.apiLogsPage, timings.apiLogs5xx, timings.apiLogsByUser, timings.apiLogsSummary),
    ).toBeLessThan(BOUND_MS);
  });
});
