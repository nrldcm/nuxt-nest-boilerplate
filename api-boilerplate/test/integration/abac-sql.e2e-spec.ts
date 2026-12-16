import { randomUUID } from 'node:crypto';
import type { DataSource, Repository, SelectQueryBuilder, ObjectLiteral } from 'typeorm';
import type { Condition } from '../../dist/access-control/condition.js';
import { validateCondition } from '../../dist/access-control/condition.js';
import { AccessControlService } from '../../dist/access-control/access-control.service.js';
import type { CompiledPolicy } from '../../dist/access-control/policy-store.service.js';
import type { Action } from '../../dist/access-control/permissions.js';
import { resourceTypeOf } from '../../dist/access-control/permissions.js';
import type { AuthUser } from '../../dist/auth/auth-user.js';
import { AuditLogEntity } from '../../dist/audit/entities/audit-log.entity.js';
import { newId } from '../../dist/database/columns.js';
import { RoleEntity } from '../../dist/roles/entities/role.entity.js';
import { roleResource } from '../../dist/roles/roles.service.js';
import { UserEntity } from '../../dist/users/entities/user.entity.js';
import { userResource } from '../../dist/users/users.service.js';
import { openDataSource, sorted } from './db.js';

const RUN = randomUUID().slice(0, 8);
const OTHER_CREATOR = randomUUID();

function subject(overrides: Partial<AuthUser> = {}): AuthUser {
  return {
    id: randomUUID(),
    email: `subject.${RUN}@example.com`,
    firstName: 'Sub',
    lastName: 'Ject',
    department: 'sales',
    status: 'active',
    roles: [{ id: randomUUID(), name: 'manager', level: 200 }],
    level: 200,
    isSuperAdmin: false,
    grants: [],
    mfa: false,
    ...overrides,
  };
}

function pdp(policies: CompiledPolicy[] = []): AccessControlService {
  const store = { active: async () => policies };
  const audit = { record: async () => undefined };
  return new AccessControlService(store as never, audit as never, { scheduleTimeZone: () => 'Asia/Manila' } as never);
}

function denyPolicy(actions: string[], condition: Condition): CompiledPolicy {
  return { id: randomUUID(), name: `deny-${randomUUID()}`, effect: 'deny', actions, condition, fields: null, valid: true };
}

interface Scenario {
  name: string;
  condition: Condition | null;
  deny?: Condition;
  rejectedByValidation?: boolean;
}

async function compareScopes<T extends ObjectLiteral & { id: string }>(options: {
  service: AccessControlService;
  user: AuthUser;
  action: Action;
  alias: string;
  query: () => SelectQueryBuilder<T>;
  rows: T[];
  resource: (row: T) => Record<string, unknown>;
}): Promise<{ sql: string[]; js: string[] }> {
  const { service, user, action, alias, rows } = options;
  const resourceType = resourceTypeOf(action);
  const scope = await service.scope(user, action);
  const qb = service.applyScope(options.query(), alias, resourceType, scope);
  const sqlIds = (await qb.select(`${alias}.id`, 'id').getRawMany<{ id: string }>()).map((r) => r.id);
  const jsIds: string[] = [];
  for (const row of rows) {
    if ((await service.decide(user, action, options.resource(row))).allowed) jsIds.push(row.id);
  }
  return { sql: sorted(sqlIds), js: sorted(jsIds) };
}

function withGrant(user: AuthUser, permission: string, condition: Condition | null): AuthUser {
  return { ...user, grants: [{ permission, condition, fields: null, role: 'it' }] };
}

describe(`ABAC scope SQL matches the evaluator on ${process.env.DB_TYPE}`, () => {
  let dataSource: DataSource;
  let users: Repository<UserEntity>;
  let roles: Repository<RoleEntity>;
  let logs: Repository<AuditLogEntity>;
  const subjects = { sales: subject(), noDepartment: subject({ department: null, level: 300 }) };
  const userRows: UserEntity[] = [];
  const roleRows: RoleEntity[] = [];
  const logRows: AuditLogEntity[] = [];

  beforeAll(async () => {
    dataSource = await openDataSource();
    users = dataSource.getRepository(UserEntity);
    roles = dataSource.getRepository(RoleEntity);
    logs = dataSource.getRepository(AuditLogEntity);

    const departments = ['sales', 'engineering', null, 'sales ops', 'sales_eu'];
    const statuses = ['active', 'suspended', 'pending'] as const;
    const creators = [subjects.sales.id, subjects.noDepartment.id, OTHER_CREATOR, null];
    let n = 0;
    for (const department of departments) {
      for (const status of statuses) {
        for (const createdById of creators) {
          n += 1;
          userRows.push({
            id: n === 1 ? subjects.sales.id : n === 2 ? subjects.noDepartment.id : newId(),
            email: `abac.${RUN}.${n}@example.com`,
            passwordHash: 'x',
            firstName: 'Abac',
            lastName: `Row${n}`,
            department,
            status,
            failedLoginCount: 0,
            lockedUntil: null,
            lastLoginAt: null,
            passwordChangedAt: null,
            sessionsValidAfter: null,
            createdById,
          } as UserEntity);
        }
      }
    }
    for (const row of userRows) await users.insert({ ...row });

    [50, 100, 199, 200, 201, 299, 300, 301, 999].forEach((level, i) => {
      roleRows.push({ id: newId(), name: `it_${RUN}_${i}`, description: null, level, isSystem: i % 3 === 0 } as RoleEntity);
    });
    for (const row of roleRows) await roles.insert({ ...row });

    const methods = ['GET', 'POST', 'PATCH', 'DELETE'];
    const statusCodes = [200, 201, 204, 301, 400, 401, 403, 404, 409, 500, 503];
    const userIds = [subjects.sales.id, subjects.noDepartment.id, null];
    let i = 0;
    for (const method of methods) {
      for (const statusCode of statusCodes) {
        const userId = userIds[i++ % userIds.length]!;
        logRows.push({
          id: newId(),
          requestId: `abac-${RUN}-${i}`,
          method,
          path: '/api/v1/x',
          route: '/api/v1/x',
          statusCode,
          durationMs: i,
          ip: '127.0.0.1',
          userId,
          userAgent: null,
          origin: null,
          referer: null,
          requestBytes: null,
          responseBytes: null,
          query: null,
          headers: null,
          createdAt: new Date(),
        });
      }
    }
    for (const row of logRows) await logs.insert({ ...row });
  });

  afterAll(async () => {
    if (!dataSource) return;
    await users.delete(userRows.map((r) => r.id));
    await roles.delete(roleRows.map((r) => r.id));
    await logs.delete(logRows.map((r) => r.id));
    await dataSource.destroy();
  });

  const userScenarios: Scenario[] = [
    { name: 'no condition', condition: null },
    { name: 'own record', condition: { attr: 'resource.id', op: 'eq', value: { ref: 'subject.id' } } },
    { name: 'same department', condition: { attr: 'resource.department', op: 'eq', value: { ref: 'subject.department' } } },
    { name: 'other department', condition: { attr: 'resource.department', op: 'ne', value: { ref: 'subject.department' } } },
    { name: 'not same department', condition: { not: { attr: 'resource.department', op: 'eq', value: { ref: 'subject.department' } } } },
    { name: 'department literal', condition: { attr: 'resource.department', op: 'eq', value: 'engineering' } },
    { name: 'department ne literal', condition: { attr: 'resource.department', op: 'ne', value: 'sales' } },
    { name: 'department in', condition: { attr: 'resource.department', op: 'in', value: ['sales', 'sales ops'] } },
    { name: 'department nin', condition: { attr: 'resource.department', op: 'nin', value: ['sales', 'engineering'] } },
    { name: 'department in empty', condition: { attr: 'resource.department', op: 'in', value: [] }, rejectedByValidation: true },
    { name: 'department nin empty', condition: { attr: 'resource.department', op: 'nin', value: [] }, rejectedByValidation: true },
    { name: 'department exists', condition: { attr: 'resource.department', op: 'exists' } },
    { name: 'department missing', condition: { not: { attr: 'resource.department', op: 'exists' } } },
    { name: 'status in', condition: { attr: 'resource.status', op: 'in', value: ['active', 'pending'] } },
    { name: 'created by me', condition: { attr: 'resource.createdById', op: 'eq', value: { ref: 'subject.id' } } },
    { name: 'not created by me', condition: { attr: 'resource.createdById', op: 'ne', value: { ref: 'subject.id' } } },
    {
      name: 'any of own, created by me, same department',
      condition: {
        any: [
          { attr: 'resource.id', op: 'eq', value: { ref: 'subject.id' } },
          { attr: 'resource.createdById', op: 'eq', value: { ref: 'subject.id' } },
          { attr: 'resource.department', op: 'eq', value: { ref: 'subject.department' } },
        ],
      },
    },
    {
      name: 'all of department and active, not created by others',
      condition: {
        all: [
          { attr: 'resource.department', op: 'in', value: ['sales', 'sales_eu', 'engineering'] },
          { attr: 'resource.status', op: 'eq', value: 'active' },
          { not: { attr: 'resource.createdById', op: 'eq', value: OTHER_CREATOR } },
        ],
      },
    },
    {
      name: 'subject-only parts resolve before SQL',
      condition: {
        all: [
          { attr: 'subject.roles', op: 'contains', value: 'manager' },
          { attr: 'subject.level', op: 'gte', value: 200 },
          { attr: 'env.ip', op: 'cidr', value: ['0.0.0.0/8', '127.0.0.0/8'] },
          { attr: 'resource.status', op: 'ne', value: 'suspended' },
        ],
      },
    },
    { name: 'subject-only false', condition: { attr: 'subject.roles', op: 'contains', value: 'auditor' } },
    {
      name: 'allow department, deny suspended',
      condition: { attr: 'resource.department', op: 'eq', value: { ref: 'subject.department' } },
      deny: { attr: 'resource.status', op: 'eq', value: 'suspended' },
    },
    {
      name: 'allow all, deny unless created by me',
      condition: null,
      deny: { not: { attr: 'resource.createdById', op: 'eq', value: { ref: 'subject.id' } } },
    },
    {
      name: 'deny null department compare',
      condition: null,
      deny: { attr: 'resource.department', op: 'eq', value: { ref: 'subject.department' } },
    },
  ];

  it('uses only valid conditions', () => {
    for (const scenario of userScenarios) {
      if (scenario.rejectedByValidation) {
        expect(validateCondition(scenario.condition!, ['users']).length).toBeGreaterThan(0);
        continue;
      }
      if (scenario.condition) expect(validateCondition(scenario.condition, ['users'])).toEqual([]);
      if (scenario.deny) expect(validateCondition(scenario.deny, ['users'])).toEqual([]);
    }
  });

  for (const scenario of userScenarios) {
    for (const [label, key] of [
      ['department sales', 'sales'],
      ['no department', 'noDepartment'],
    ] as const) {
      it(`users: ${scenario.name} (${label})`, async () => {
        const service = pdp(scenario.deny ? [denyPolicy(['users:read'], scenario.deny)] : []);
        const user = withGrant(subjects[key], 'users:read', scenario.condition);
        const ids = userRows.map((r) => r.id);
        const { sql, js } = await compareScopes({
          service,
          user,
          action: 'users:read',
          alias: 'u',
          query: () => users.createQueryBuilder('u').where('u.id IN (:...ids)', { ids }),
          rows: userRows,
          resource: (row) => userResource(row),
        });
        expect(sql).toEqual(js);
      });
    }
  }

  it('users: matches are non-trivial for the department scenarios', async () => {
    const user = withGrant(subjects.sales, 'users:read', userScenarios[2]!.condition);
    const { sql } = await compareScopes({
      service: pdp(),
      user,
      action: 'users:read',
      alias: 'u',
      query: () => users.createQueryBuilder('u').where('u.id IN (:...ids)', { ids: userRows.map((r) => r.id) }),
      rows: userRows,
      resource: (row) => userResource(row),
    });
    expect(sql.length).toBe(12);
    const none = withGrant(subjects.noDepartment, 'users:read', userScenarios[2]!.condition);
    expect(await pdp().scope(none, 'users:read')).toEqual({ kind: 'none' });
  });

  const roleScenarios: Scenario[] = [
    { name: 'below my level', condition: { attr: 'resource.level', op: 'lt', value: { ref: 'subject.level' } } },
    { name: 'at most my level', condition: { attr: 'resource.level', op: 'lte', value: { ref: 'subject.level' } } },
    { name: 'above 199', condition: { attr: 'resource.level', op: 'gt', value: 199 } },
    { name: 'at least 300', condition: { attr: 'resource.level', op: 'gte', value: 300 } },
    { name: 'not system', condition: { attr: 'resource.isSystem', op: 'eq', value: false } },
    { name: 'system', condition: { attr: 'resource.isSystem', op: 'eq', value: true } },
    {
      name: 'below my level and not system',
      condition: {
        all: [
          { attr: 'resource.level', op: 'lt', value: { ref: 'subject.level' } },
          { attr: 'resource.isSystem', op: 'ne', value: true },
        ],
      },
    },
    { name: 'level in list', condition: { attr: 'resource.level', op: 'in', value: [100, 300, 999] } },
    {
      name: 'allow all, deny at or above my level',
      condition: null,
      deny: { attr: 'resource.level', op: 'gte', value: { ref: 'subject.level' } },
    },
  ];

  for (const scenario of roleScenarios) {
    for (const key of ['sales', 'noDepartment'] as const) {
      it(`roles: ${scenario.name} (level ${subjects[key].level})`, async () => {
        expect(validateCondition(scenario.condition ?? scenario.deny!, ['roles'])).toEqual([]);
        const service = pdp(scenario.deny ? [denyPolicy(['roles:read'], scenario.deny)] : []);
        const ids = roleRows.map((r) => r.id);
        const { sql, js } = await compareScopes({
          service,
          user: withGrant(subjects[key], 'roles:read', scenario.condition),
          action: 'roles:read',
          alias: 'r',
          query: () => roles.createQueryBuilder('r').where('r.id IN (:...ids)', { ids }),
          rows: roleRows,
          resource: (row) => roleResource(row),
        });
        expect(sql).toEqual(js);
        expect(js.length).toBeGreaterThan(0);
      });
    }
  }

  const logScenarios: Scenario[] = [
    { name: 'server errors', condition: { attr: 'resource.statusCode', op: 'gte', value: 500 } },
    {
      name: 'client errors',
      condition: {
        all: [
          { attr: 'resource.statusCode', op: 'gte', value: 400 },
          { attr: 'resource.statusCode', op: 'lt', value: 500 },
        ],
      },
    },
    { name: 'writes', condition: { attr: 'resource.method', op: 'in', value: ['POST', 'PATCH', 'DELETE'] } },
    { name: 'not GET', condition: { attr: 'resource.method', op: 'ne', value: 'GET' } },
    { name: 'my requests', condition: { attr: 'resource.userId', op: 'eq', value: { ref: 'subject.id' } } },
    { name: 'anonymous requests', condition: { not: { attr: 'resource.userId', op: 'exists' } } },
    {
      name: 'mine or failures',
      condition: {
        any: [
          { attr: 'resource.userId', op: 'eq', value: { ref: 'subject.id' } },
          { attr: 'resource.statusCode', op: 'nin', value: [200, 201, 204, 301] },
        ],
      },
    },
    {
      name: 'allow all, deny other users',
      condition: null,
      deny: {
        all: [
          { attr: 'resource.userId', op: 'exists' },
          { attr: 'resource.userId', op: 'ne', value: { ref: 'subject.id' } },
        ],
      },
    },
  ];

  for (const scenario of logScenarios) {
    it(`audit-logs: ${scenario.name}`, async () => {
      expect(validateCondition(scenario.condition ?? scenario.deny!, ['audit-logs'])).toEqual([]);
      const service = pdp(scenario.deny ? [denyPolicy(['audit-logs:read'], scenario.deny)] : []);
      const ids = logRows.map((r) => r.id);
      const { sql, js } = await compareScopes({
        service,
        user: withGrant(subjects.sales, 'audit-logs:read', scenario.condition),
        action: 'audit-logs:read',
        alias: 'l',
        query: () => logs.createQueryBuilder('l').where('l.id IN (:...ids)', { ids }),
        rows: logRows,
        resource: (row) => ({ userId: row.userId, method: row.method, statusCode: row.statusCode }),
      });
      expect(sql).toEqual(js);
      expect(js.length).toBeGreaterThan(0);
    });
  }
});
