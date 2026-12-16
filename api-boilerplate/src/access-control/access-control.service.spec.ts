import { ForbiddenException, Logger } from '@nestjs/common';
import type { SelectQueryBuilder } from 'typeorm';
import type { AuditService } from '../audit/audit.service.js';
import type { AuthUser, Grant } from '../auth/auth-user.js';
import { runWithRequestContext } from '../common/request-context.js';
import { AccessControlService, type AccessScope } from './access-control.service.js';
import type { EnvironmentAttributes } from './attributes.js';
import type { Condition } from './condition.js';
import type { CompiledPolicy, PolicyStore } from './policy-store.service.js';
import type { RuntimeConfigService } from '../system/runtime-config.service.js';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_ID = '22222222-2222-4222-8222-222222222222';
const OWN_RECORD: Condition = { attr: 'resource.id', op: 'eq', value: { ref: 'subject.id' } };
const SAME_DEPARTMENT: Condition = { attr: 'resource.department', op: 'eq', value: { ref: 'subject.department' } };
const OFFICE_ENV: EnvironmentAttributes = { ip: '10.0.0.5', hour: 9, dayOfWeek: 2, localHour: 17, localDay: 2 };
const HOME_ENV: EnvironmentAttributes = { ip: '203.0.113.9', hour: 9, dayOfWeek: 2, localHour: 17, localDay: 2 };

function user(grants: Partial<Grant>[] = [], overrides: Partial<AuthUser> = {}): AuthUser {
  return {
    id: USER_ID,
    email: 'ana@example.com',
    firstName: 'Ana',
    lastName: 'Cruz',
    department: 'sales',
    status: 'active',
    roles: [
      { id: 'r1', name: 'manager', level: 200 },
      { id: 'r2', name: 'user', level: 100 },
    ],
    level: 200,
    isSuperAdmin: false,
    grants: grants.map((g) => ({ permission: 'users:read', condition: null, fields: null, role: 'manager', ...g })),
    mfa: false,
    ...overrides,
  };
}

function policy(overrides: Partial<CompiledPolicy>): CompiledPolicy {
  return { id: 'p', name: 'p', effect: 'deny', actions: ['users:read'], condition: null, fields: null, valid: true, ...overrides };
}

function setup(policies: CompiledPolicy[] = []) {
  const store = { active: vi.fn(async () => policies) } as unknown as PolicyStore;
  const record = vi.fn(async () => undefined);
  const audit = { record } as unknown as AuditService;
  return { service: new AccessControlService(store, audit, { scheduleTimeZone: () => 'Asia/Manila' } as unknown as RuntimeConfigService), record };
}

function fakeQuery() {
  const andWhere = vi.fn();
  const query = {
    escape: (identifier: string) => `"${identifier}"`,
    andWhere: andWhere.mockImplementation(() => query),
  };
  return { query: query as unknown as SelectQueryBuilder<object>, andWhere };
}

describe('AccessControlService', () => {
  afterEach(() => vi.restoreAllMocks());

  describe('subjectOf / currentEnvironment', () => {
    it('builds subject attributes from the user', () => {
      const { service } = setup();
      expect(service.subjectOf(user([], { mfa: true }))).toEqual({
        id: USER_ID,
        email: 'ana@example.com',
        department: 'sales',
        status: 'active',
        roles: ['manager', 'user'],
        level: 200,
        mfa: true,
      });
    });

    it('reads the IP from the request context and the time in UTC and in the time zone of the organization', () => {
      const { service } = setup();
      const now = new Date('2026-03-08T23:30:00Z');
      expect(service.currentEnvironment(now)).toEqual({ ip: '0.0.0.0', hour: 23, dayOfWeek: 0, localHour: 7, localDay: 1 });
      const env = runWithRequestContext({ requestId: 'req-12345678', ip: '10.9.8.7', userAgent: null }, () =>
        service.currentEnvironment(now),
      );
      expect(env.ip).toBe('10.9.8.7');
    });
  });

  describe('decide', () => {
    it('denies without a matching grant', async () => {
      const { service } = setup();
      expect(await service.decide(user(), 'users:read')).toEqual({
        allowed: false,
        reason: 'no-matching-grant',
        conditional: false,
        grantedBy: [],
        deniedBy: [],
        fields: [],
      });
      expect((await service.decide(user([{ permission: 'roles:read' }]), 'users:read')).allowed).toBe(false);
    });

    it('allows with an unconditional role grant (RBAC)', async () => {
      const { service } = setup();
      const decision = await service.decide(user([{ permission: 'users:*', role: 'admin' }]), 'users:delete');
      expect(decision).toMatchObject({ allowed: true, reason: 'granted', conditional: false, grantedBy: ['role:admin/users:*'] });
      expect(decision.fields).toBeNull();
    });

    it('allows super admins through their "*" grant', async () => {
      const { service } = setup();
      const admin = user([{ permission: '*', role: 'super_admin' }], { isSuperAdmin: true });
      for (const action of ['users:delete', 'policies:update', 'audit-logs:read'] as const) {
        expect((await service.decide(admin, action)).allowed).toBe(true);
      }
    });

    it('keeps the system tools away from "*", in a role and in an allow policy', async () => {
      const { service } = setup([policy({ name: 'allow-all', effect: 'allow', actions: ['*'] })]);
      const admin = user([{ permission: '*', role: 'super_admin' }], { isSuperAdmin: true });
      const developer = user([{ permission: 'system:*', role: 'developer' }]);
      for (const action of ['system:config:read', 'system:config:write', 'system:restart', 'system:schedule'] as const) {
        expect(await service.decide(admin, action)).toMatchObject({ allowed: false, reason: 'no-matching-grant' });
        expect((await service.decide(developer, action)).allowed).toBe(true);
      }
      expect((await service.decide(admin, 'settings:update')).allowed).toBe(true);
    });

    it('still lets a deny policy on "*" refuse the system tools', async () => {
      const { service } = setup([policy({ name: 'freeze', actions: ['*'] })]);
      const developer = user([{ permission: 'system:*', role: 'developer' }]);
      expect(await service.decide(developer, 'system:restart')).toMatchObject({ allowed: false, deniedBy: ['policy:freeze'] });
    });

    it('is conditional at route level and decided per record (ABAC)', async () => {
      const { service } = setup();
      const actor = user([{ permission: 'users:read', condition: SAME_DEPARTMENT }]);
      expect(await service.decide(actor, 'users:read')).toMatchObject({ allowed: true, reason: 'conditional', conditional: true });
      expect(await service.decide(actor, 'users:read', { department: 'sales' })).toMatchObject({ allowed: true, reason: 'granted' });
      expect(await service.decide(actor, 'users:read', { department: 'hr' })).toMatchObject({
        allowed: false,
        reason: 'no-matching-grant',
      });
      expect((await service.decide(actor, 'users:read', { department: null })).allowed).toBe(false);
    });

    it('never matches department conditions for a user without a department', async () => {
      const { service } = setup();
      const actor = user([{ permission: 'users:read', condition: SAME_DEPARTMENT }], { department: null });
      expect((await service.decide(actor, 'users:read')).allowed).toBe(false);
      expect((await service.decide(actor, 'users:read', { department: null })).allowed).toBe(false);
    });

    it('allows through an allow policy (PBAC)', async () => {
      const { service } = setup([policy({ name: 'auditors-read', effect: 'allow', condition: { attr: 'subject.roles', op: 'contains', value: 'manager' } })]);
      expect(await service.decide(user(), 'users:read')).toMatchObject({ allowed: true, grantedBy: ['policy:auditors-read'] });
      expect((await service.decide(user([], { roles: [] }), 'users:read')).allowed).toBe(false);
    });

    it('ignores invalid allow policies', async () => {
      const { service } = setup([policy({ effect: 'allow', valid: false })]);
      expect((await service.decide(user(), 'users:read')).allowed).toBe(false);
    });

    it('ignores policies for other actions', async () => {
      const { service } = setup([policy({ name: 'no-deletes', actions: ['users:delete'] })]);
      expect((await service.decide(user([{ permission: 'users:*' }]), 'users:read')).allowed).toBe(true);
    });

    it('lets a matching deny policy override every grant, including "*"', async () => {
      const { service } = setup([policy({ name: 'lockdown', actions: ['users:*'] })]);
      const admin = user([{ permission: '*', role: 'super_admin' }], { isSuperAdmin: true });
      expect(await service.decide(admin, 'users:read')).toEqual({
        allowed: false,
        reason: 'denied-by-policy',
        conditional: false,
        grantedBy: [],
        deniedBy: ['policy:lockdown'],
        fields: [],
      });
    });

    it('applies deny policies over the environment', async () => {
      const { service } = setup([
        policy({ name: 'office-only', actions: ['users:read'], condition: { not: { attr: 'env.ip', op: 'cidr', value: ['10.0.0.0/8'] } } }),
      ]);
      const actor = user([{ permission: 'users:read' }]);
      expect((await service.decide(actor, 'users:read', undefined, OFFICE_ENV)).allowed).toBe(true);
      expect(await service.decide(actor, 'users:read', undefined, HOME_ENV)).toMatchObject({
        allowed: false,
        deniedBy: ['policy:office-only'],
      });
    });

    it('applies deny policies over the subject', async () => {
      const { service } = setup([policy({ name: 'mfa', actions: ['users:delete'], condition: { not: { attr: 'subject.mfa', op: 'eq', value: true } } })]);
      const admin = user([{ permission: 'users:*' }]);
      expect((await service.decide(admin, 'users:delete')).allowed).toBe(false);
      expect((await service.decide({ ...admin, mfa: true }, 'users:delete')).allowed).toBe(true);
    });

    it('defers resource-conditional denies at route level and applies them per record', async () => {
      const { service } = setup([
        policy({ name: 'protect-system', actions: ['roles:update'], condition: { attr: 'resource.isSystem', op: 'eq', value: true } }),
      ]);
      const admin = user([{ permission: 'roles:*' }]);
      expect((await service.decide(admin, 'roles:update')).allowed).toBe(true);
      expect(await service.decide(admin, 'roles:update', { isSystem: true })).toMatchObject({
        allowed: false,
        reason: 'denied-by-policy',
      });
      expect((await service.decide(admin, 'roles:update', { isSystem: false })).allowed).toBe(true);
    });

    it('fails closed on invalid deny policies', async () => {
      const { service } = setup([policy({ name: 'broken', valid: false, condition: { attr: 'resource.nope', op: 'exists' } })]);
      expect(await service.decide(user([{ permission: '*' }]), 'users:read')).toMatchObject({
        allowed: false,
        deniedBy: ['policy:broken'],
      });
    });

    describe('field-level permissions', () => {
      it('unions the fields of matching grants', async () => {
        const { service } = setup();
        const actor = user([
          { permission: 'users:update', fields: ['firstName'] },
          { permission: 'users:update', fields: ['lastName'] },
        ]);
        const decision = await service.decide(actor, 'users:update', { id: USER_ID });
        expect(decision.fields?.sort()).toEqual(['firstName', 'lastName']);
      });

      it('allows every field when any matching grant has no field list', async () => {
        const { service } = setup();
        const actor = user([{ permission: 'users:update', fields: ['firstName'] }, { permission: 'users:*' }]);
        expect((await service.decide(actor, 'users:update', { id: USER_ID })).fields).toBeNull();
      });

      it('only counts fields of grants that match the record', async () => {
        const { service } = setup();
        const actor = user([
          { permission: 'users:update', condition: OWN_RECORD, fields: ['firstName', 'lastName'] },
          { permission: 'users:update', condition: SAME_DEPARTMENT, fields: ['department'] },
        ]);
        expect((await service.decide(actor, 'users:update', { id: OTHER_ID, department: 'sales' })).fields).toEqual(['department']);
        expect((await service.decide(actor, 'users:update', { id: USER_ID, department: 'hr' })).fields?.sort()).toEqual([
          'firstName',
          'lastName',
        ]);
      });

      it('drops fields the action does not scope', async () => {
        const { service } = setup();
        const actor = user([{ permission: 'users:update', fields: ['firstName', 'passwordHash'] }]);
        expect((await service.decide(actor, 'users:update', { id: USER_ID })).fields).toEqual(['firstName']);
      });

      it('takes fields from allow policies', async () => {
        const { service } = setup([policy({ name: 'names', effect: 'allow', actions: ['users:update'], fields: ['lastName'] })]);
        expect((await service.decide(user(), 'users:update', { id: OTHER_ID })).fields).toEqual(['lastName']);
      });
    });
  });

  describe('enforce', () => {
    it('returns the decision when allowed, without auditing', async () => {
      const { service, record } = setup();
      const decision = await service.enforce(user([{ permission: 'users:read', condition: OWN_RECORD }]), 'users:read', { id: USER_ID });
      expect(decision.allowed).toBe(true);
      expect(record).not.toHaveBeenCalled();
    });

    it('audits the denial and throws 403', async () => {
      const { service, record } = setup([policy({ name: 'no-deletes', actions: ['users:delete'] })]);
      await expect(service.enforce(user([{ permission: 'users:*' }]), 'users:delete', { id: OTHER_ID }, OTHER_ID)).rejects.toThrow(
        ForbiddenException,
      );
      expect(record).toHaveBeenCalledWith({
        action: 'users:delete',
        outcome: 'denied',
        actorId: USER_ID,
        resourceType: 'users',
        resourceId: OTHER_ID,
        details: { reason: 'denied-by-policy', deniedBy: ['policy:no-deletes'] },
      });
    });

    it('records a null resource id when none is given', async () => {
      const { service, record } = setup();
      await expect(service.enforce(user(), 'roles:read', { level: 1 })).rejects.toThrow(ForbiddenException);
      expect(record).toHaveBeenCalledWith(expect.objectContaining({ resourceType: 'roles', resourceId: null }));
    });
  });

  describe('scope', () => {
    it('is none without grants', async () => {
      const { service } = setup();
      expect(await service.scope(user(), 'users:read')).toEqual({ kind: 'none' });
    });

    it('is all with an unconditional grant', async () => {
      const { service } = setup();
      expect(await service.scope(user([{ permission: 'users:read' }]), 'users:read')).toEqual({ kind: 'all' });
      expect(
        await service.scope(user([{ permission: 'users:read', condition: OWN_RECORD }, { permission: 'users:*' }]), 'users:read'),
      ).toEqual({ kind: 'all' });
    });

    it('filters by the residual of a conditional grant', async () => {
      const { service } = setup();
      expect(await service.scope(user([{ permission: 'users:read', condition: OWN_RECORD }]), 'users:read')).toEqual({
        kind: 'filter',
        allow: { attr: 'resource.id', op: 'eq', value: USER_ID },
        deny: false,
      });
    });

    it('combines several conditional grants with any', async () => {
      const { service } = setup();
      const scope = await service.scope(
        user([
          { permission: 'users:read', condition: OWN_RECORD },
          { permission: 'users:read', condition: SAME_DEPARTMENT },
        ]),
        'users:read',
      );
      expect(scope).toEqual({
        kind: 'filter',
        allow: {
          any: [
            { attr: 'resource.id', op: 'eq', value: USER_ID },
            { attr: 'resource.department', op: 'eq', value: 'sales' },
          ],
        },
        deny: false,
      });
    });

    it('drops grants that cannot match the subject', async () => {
      const { service } = setup();
      const actor = user([{ permission: 'users:read', condition: SAME_DEPARTMENT }], { department: null });
      expect(await service.scope(actor, 'users:read')).toEqual({ kind: 'none' });
    });

    it('is none when a deny policy matches outright, or is invalid', async () => {
      expect(await setup([policy({})]).service.scope(user([{ permission: '*' }]), 'users:read')).toEqual({ kind: 'none' });
      expect(await setup([policy({ valid: false })]).service.scope(user([{ permission: '*' }]), 'users:read')).toEqual({ kind: 'none' });
    });

    it('ignores deny policies that cannot match the subject', async () => {
      const { service } = setup([policy({ condition: { attr: 'subject.mfa', op: 'eq', value: true } })]);
      expect(await service.scope(user([{ permission: 'users:read' }]), 'users:read')).toEqual({ kind: 'all' });
    });

    it('subtracts resource-conditional deny policies', async () => {
      const { service } = setup([
        policy({ condition: { attr: 'resource.status', op: 'eq', value: 'suspended' } }),
        policy({ condition: { attr: 'resource.department', op: 'eq', value: 'hr' } }),
      ]);
      expect(await service.scope(user([{ permission: 'users:read' }]), 'users:read')).toEqual({
        kind: 'filter',
        allow: true,
        deny: {
          any: [
            { attr: 'resource.status', op: 'eq', value: 'suspended' },
            { attr: 'resource.department', op: 'eq', value: 'hr' },
          ],
        },
      });
    });
  });

  describe('applyScope', () => {
    it('leaves the query alone for all', () => {
      const { service } = setup();
      const { query, andWhere } = fakeQuery();
      expect(service.applyScope(query, 'u', 'users', { kind: 'all' })).toBe(query);
      expect(andWhere).not.toHaveBeenCalled();
    });

    it('matches nothing for none', () => {
      const { service } = setup();
      const { query, andWhere } = fakeQuery();
      service.applyScope(query, 'u', 'users', { kind: 'none' });
      expect(andWhere).toHaveBeenCalledWith('1=0');
    });

    it('adds "allow AND NOT deny" with unique bound parameters', () => {
      const { service } = setup();
      const { query, andWhere } = fakeQuery();
      service.applyScope(query, 'u', 'users', {
        kind: 'filter',
        allow: { attr: 'resource.id', op: 'eq', value: USER_ID },
        deny: { attr: 'resource.status', op: 'eq', value: 'suspended' },
      });
      const [sql, params] = andWhere.mock.calls[0] as [string, Record<string, unknown>];
      expect(sql).toMatch(
        /^\(\("u"\."id" IS NOT NULL AND "u"\."id" = :(acl_\d+)\) AND NOT \("u"\."status" IS NOT NULL AND "u"\."status" = :(acl_\d+)\)\)$/,
      );
      const names = Object.keys(params);
      expect(names).toHaveLength(2);
      expect(new Set(names).size).toBe(2);
      expect(Object.values(params).sort()).toEqual([USER_ID, 'suspended'].sort());
    });

    it('uses fresh parameter names on every call', () => {
      const { service } = setup();
      const first = fakeQuery();
      const second = fakeQuery();
      const scope: AccessScope = {
        kind: 'filter',
        allow: { attr: 'resource.id', op: 'exists' },
        deny: { attr: 'resource.status', op: 'in', value: ['pending'] },
      };
      service.applyScope(first.query, 'u', 'users', scope);
      service.applyScope(second.query, 'u', 'users', scope);
      const a = Object.keys(first.andWhere.mock.calls[0]![1] as object);
      const b = Object.keys(second.andWhere.mock.calls[0]![1] as object);
      expect(a.some((name) => b.includes(name))).toBe(false);
    });

    it('matches nothing when the scope cannot be translated', () => {
      const errors = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      const { service } = setup();
      const { query, andWhere } = fakeQuery();
      service.applyScope(query, 'u', 'users', { kind: 'filter', allow: { attr: 'resource.email', op: 'contains', value: 'x' }, deny: false });
      expect(andWhere).toHaveBeenCalledWith('1=0');
      expect(errors).toHaveBeenCalled();
    });

    it('rethrows unexpected errors', () => {
      const { service } = setup();
      const query = {
        escape: () => {
          throw new TypeError('boom');
        },
        andWhere: vi.fn(),
      } as unknown as SelectQueryBuilder<object>;
      expect(() =>
        service.applyScope(query, 'u', 'users', { kind: 'filter', allow: { attr: 'resource.id', op: 'exists' }, deny: false }),
      ).toThrow(TypeError);
    });
  });
});
