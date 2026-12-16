import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { QueryFailedError, type DataSource } from 'typeorm';
import { AccessControlService } from '../access-control/access-control.service.js';
import type { Condition } from '../access-control/condition.js';
import type { CompiledPolicy, PolicyStore } from '../access-control/policy-store.service.js';
import type { AuditEntry, AuditService } from '../audit/audit.service.js';
import type { AuthUserLoader } from '../auth/auth-user.loader.js';
import type { AuthUser, Grant } from '../auth/auth-user.js';
import { RoleEntity } from '../roles/entities/role.entity.js';
import { UserEntity } from '../users/entities/user.entity.js';
import { PolicyEntity } from './entities/policy.entity.js';
import { attributeCatalogSchema, type CreatePolicyInput } from './policies.schemas.js';
import { PoliciesService } from './policies.service.js';
import { primaryReadReplica } from '../database/read-replica.testing.js';
import type { RuntimeConfigService } from '../system/runtime-config.service.js';

const OWN_RECORD: Condition = { attr: 'resource.id', op: 'eq', value: { ref: 'subject.id' } };

function grant(permission: string, condition: Condition | null = null, fields: string[] | null = null): Grant {
  return { permission, condition, fields, role: 'test' };
}

function actor(id: string, level: number, grants: Grant[], isSuperAdmin = false): AuthUser {
  return {
    id,
    email: `${id.slice(0, 4)}@example.com`,
    firstName: 'A',
    lastName: 'B',
    department: 'sales',
    status: 'active',
    roles: [],
    level,
    isSuperAdmin,
    grants,
    mfa: false,
  };
}

const ADMIN = actor('a0000000-0000-4000-8000-000000000001', 500, [grant('users:*'), grant('policies:*')]);
const SUPER = actor('a0000000-0000-4000-8000-000000000002', 1000, [grant('*')], true);
const SUBJECT = actor('a0000000-0000-4000-8000-000000000003', 100, [grant('users:read', OWN_RECORD)]);
const OTHER_ID = 'a0000000-0000-4000-8000-000000000004';
const ROLE_ID = 'b0000000-0000-4000-8000-000000000001';

function userRow(id: string, department = 'sales'): UserEntity {
  return { id, email: `${id.slice(0, 4)}@example.com`, department, status: 'active', createdById: null } as UserEntity;
}

class FakeDatabase {
  policies = new Map<string, PolicyEntity>();
  users = new Map<string, UserEntity>([
    [SUBJECT.id, userRow(SUBJECT.id)],
    [OTHER_ID, userRow(OTHER_ID, 'finance')],
  ]);
  insertError?: Error;
  beforeUpdate?: () => void;

  addPolicy(id: string, overrides: Partial<PolicyEntity> = {}): PolicyEntity {
    const policy = {
      id,
      name: `policy-${id.slice(0, 4)}`,
      description: null,
      effect: 'deny',
      actions: ['users:delete'],
      condition: null,
      fields: null,
      enabled: true,
      isSystem: false,
      createdById: null,
      updatedById: null,
      createdAt: new Date(0),
      updatedAt: new Date(0),
      rowVersion: 1,
      ...overrides,
    } as PolicyEntity;
    this.policies.set(id, policy);
    return policy;
  }

  private repository(entity: unknown) {
    if (entity === PolicyEntity) {
      return {
        findOneBy: async ({ id }: { id: string }) => (this.policies.has(id) ? { ...this.policies.get(id)! } : null),
        insert: async (row: PolicyEntity) => {
          if (this.insertError) throw this.insertError;
          this.addPolicy(row.id, row);
        },
        delete: async ({ id }: { id: string }) => void this.policies.delete(id),
      };
    }
    if (entity === UserEntity) return { findOneBy: async ({ id }: { id: string }) => this.users.get(id) ?? null };
    if (entity === RoleEntity) {
      return {
        findOneBy: async ({ id }: { id: string }) =>
          id === ROLE_ID ? ({ id, name: 'support', level: 150, isSystem: false } as RoleEntity) : null,
      };
    }
    throw new Error('unexpected repository');
  }

  dataSource(): DataSource {
    const manager = {
      getRepository: (e: unknown) => this.repository(e),
      createQueryBuilder: () => {
        const state: { set?: Partial<PolicyEntity>; id?: string; version?: number } = {};
        const qb = {
          update: () => qb,
          set: (changes: Partial<PolicyEntity>) => ((state.set = changes), qb),
          where: (_: string, p: { id: string }) => ((state.id = p.id), qb),
          andWhere: (_: string, p: { version: number }) => ((state.version = p.version), qb),
          execute: async () => {
            this.beforeUpdate?.();
            const row = this.policies.get(state.id!);
            if (!row || row.rowVersion !== state.version) return { affected: 0 };
            Object.assign(row, state.set);
            row.rowVersion += 1;
            return { affected: 1 };
          },
        };
        return qb;
      },
    };
    return {
      getRepository: (e: unknown) => this.repository(e),
      transaction: async (work: (m: typeof manager) => Promise<unknown>) => work(manager),
    } as unknown as DataSource;
  }
}

function setup(active: CompiledPolicy[] = []) {
  const db = new FakeDatabase();
  const audits: AuditEntry[] = [];
  const audit = { record: vi.fn(async (entry: AuditEntry) => void audits.push(entry)) } as unknown as AuditService;
  const store = { active: async () => active, invalidate: vi.fn() };
  const access = new AccessControlService(store as unknown as PolicyStore, audit, { scheduleTimeZone: () => 'Asia/Manila' } as unknown as RuntimeConfigService);
  const loader = {
    load: vi.fn(async (id: string) => (id === SUBJECT.id ? { user: SUBJECT, sessionsValidAfter: null } : null)),
  };
  const service = new PoliciesService(db.dataSource(), access, store as unknown as PolicyStore, audit, loader as unknown as AuthUserLoader, primaryReadReplica(db.dataSource()));
  return { db, audits, store, service };
}

const allowRead: CreatePolicyInput = { name: 'read-users', effect: 'allow', actions: ['users:read'], enabled: true };
const denyDelete: CreatePolicyInput = { name: 'no-deletes', effect: 'deny', actions: ['users:delete'], enabled: true };

describe('PoliciesService', () => {
  it('describes every attribute', () => {
    const { service } = setup();
    const catalog = service.attributes();
    expect(catalog.operators).toContain('cidr');
    expect(catalog.subject.map((a) => a.name)).toEqual(['id', 'email', 'department', 'status', 'roles', 'level', 'mfa']);
    expect(catalog.environment.map((a) => a.name)).toEqual(['ip', 'localDay', 'localHour', 'hour', 'dayOfWeek']);
    expect(catalog.environment.find((a) => a.name === 'localHour')).toMatchObject({ label: 'Time of day', input: 'hour' });
    expect(catalog.environment.find((a) => a.name === 'hour')).toMatchObject({ advanced: true });
    expect(catalog.timeZone).toBe('Asia/Manila');
    expect(catalog.fieldScopedActions).toEqual({ 'users:update': ['firstName', 'lastName', 'department', 'email'] });
    expect(attributeCatalogSchema.parse(catalog)).toEqual(catalog);
    expect(catalog.resources['audit-logs']).toContainEqual(expect.objectContaining({ name: 'method', enum: expect.arrayContaining(['GET']) }));
    expect(Object.keys(catalog.resources)).toEqual(['users', 'roles', 'permissions', 'policies', 'audit-trail', 'audit-logs', 'settings', 'system', 'sso-clients']);
  });

  describe('create', () => {
    it('stores the policy, audits it and invalidates the cache', async () => {
      const { service, store, audits } = setup();
      const created = await service.create(ADMIN, denyDelete);
      expect(created).toMatchObject({ name: 'no-deletes', effect: 'deny', isSystem: false, enabled: true });
      expect(store.invalidate).toHaveBeenCalledTimes(1);
      expect(audits.at(-1)).toMatchObject({ action: 'policies:create', outcome: 'success', resourceId: created.id });
    });

    it('refuses fields on deny policies', async () => {
      const { service } = setup();
      await expect(service.create(ADMIN, { ...denyDelete, actions: ['users:update'], fields: ['email'] })).rejects.toThrow('allow policies');
    });

    it.each([['policies:update'], ['policies:*'], ['*']])('refuses deny policies that cover %s', async (action) => {
      const { service } = setup();
      await expect(service.create(SUPER, { ...denyDelete, actions: [action] })).rejects.toThrow('lock everyone out');
    });

    it('rejects conditions that do not fit the actions', async () => {
      const { service } = setup();
      await expect(
        service.create(ADMIN, { ...denyDelete, condition: { attr: 'resource.level', op: 'gt', value: 1 } }),
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(
        service.create(SUPER, { ...denyDelete, actions: ['users:delete', 'roles:delete'], condition: { attr: 'resource.department', op: 'eq', value: 'x' } }),
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(
        service.create(ADMIN, { ...denyDelete, condition: { attr: 'subject.mfa', op: 'eq', value: false } }),
      ).resolves.toBeDefined();
    });

    it('validates fields against field-scoped actions', async () => {
      const { service } = setup();
      await expect(service.create(ADMIN, { ...allowRead, fields: ['email'] })).rejects.toBeInstanceOf(BadRequestException);
      await expect(service.create(ADMIN, { ...allowRead, actions: ['users:update'], fields: ['role'] })).rejects.toBeInstanceOf(BadRequestException);
      await expect(service.create(ADMIN, { ...allowRead, actions: ['users:update'], fields: ['email'] })).resolves.toMatchObject({ fields: ['email'] });
    });

    it('requires allow policies to be delegable', async () => {
      const { service } = setup();
      await expect(service.create(ADMIN, { ...allowRead, actions: ['roles:read'] })).rejects.toBeInstanceOf(ForbiddenException);
      await expect(service.create(ADMIN, allowRead)).resolves.toBeDefined();
      await expect(service.create(SUPER, { ...allowRead, name: 'all', actions: ['*'] })).resolves.toBeDefined();
    });

    it('needs policies:create', async () => {
      const { service } = setup();
      await expect(service.create(actor(OTHER_ID, 500, [grant('users:*')]), denyDelete)).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('turns a unique violation into 409 and keeps the cache', async () => {
      const { service, db, store } = setup();
      db.insertError = new QueryFailedError('INSERT', [], Object.assign(new Error('dup'), { code: 'ER_DUP_ENTRY' }));
      await expect(service.create(ADMIN, denyDelete)).rejects.toBeInstanceOf(ConflictException);
      expect(store.invalidate).not.toHaveBeenCalled();
    });
  });

  describe('get, update and remove', () => {
    it('answers 404 without policies:read', async () => {
      const { service, db } = setup();
      const policy = db.addPolicy('c0000000-0000-4000-8000-000000000001');
      await expect(service.get(SUBJECT, policy.id)).rejects.toBeInstanceOf(NotFoundException);
      await expect(service.get(ADMIN, policy.id)).resolves.toMatchObject({ id: policy.id });
      await expect(service.get(ADMIN, 'c0000000-0000-4000-8000-00000000000f')).rejects.toBeInstanceOf(NotFoundException);
    });

    it('updates and invalidates the cache', async () => {
      const { service, db, store } = setup();
      const policy = db.addPolicy('c0000000-0000-4000-8000-000000000001');
      await expect(service.update(ADMIN, policy.id, { enabled: false })).resolves.toMatchObject({ enabled: false });
      expect(db.policies.get(policy.id)!.updatedById).toBe(ADMIN.id);
      expect(store.invalidate).toHaveBeenCalledTimes(1);
    });

    it('validates the merged definition', async () => {
      const { service, db } = setup();
      const policy = db.addPolicy('c0000000-0000-4000-8000-000000000001', { effect: 'allow', actions: ['users:update'], fields: ['email'] });
      await expect(service.update(ADMIN, policy.id, { effect: 'deny' })).rejects.toThrow('allow policies');
      await expect(service.update(ADMIN, policy.id, { actions: ['users:read'] })).rejects.toBeInstanceOf(BadRequestException);
    });

    it('refuses built-in policies', async () => {
      const { service, db } = setup();
      const policy = db.addPolicy('c0000000-0000-4000-8000-000000000001', { isSystem: true });
      await expect(service.update(SUPER, policy.id, { enabled: false })).rejects.toThrow('Built-in policies');
      await expect(service.remove(SUPER, policy.id)).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('answers 409 on a concurrent change', async () => {
      const { service, db } = setup();
      const policy = db.addPolicy('c0000000-0000-4000-8000-000000000001');
      db.beforeUpdate = () => (db.policies.get(policy.id)!.rowVersion += 1);
      await expect(service.update(ADMIN, policy.id, { enabled: false })).rejects.toBeInstanceOf(ConflictException);
    });

    it('removes and invalidates the cache', async () => {
      const { service, db, store, audits } = setup();
      const policy = db.addPolicy('c0000000-0000-4000-8000-000000000001');
      await service.remove(ADMIN, policy.id);
      expect(db.policies.has(policy.id)).toBe(false);
      expect(store.invalidate).toHaveBeenCalledTimes(1);
      expect(audits.at(-1)).toMatchObject({ action: 'policies:delete', details: { policy: { id: policy.id } } });
    });
  });

  describe('simulate', () => {
    it('decides as the chosen user against a stored record', async () => {
      const { service } = setup();
      const own = await service.simulate(ADMIN, { userId: SUBJECT.id, action: 'users:read', resourceId: SUBJECT.id });
      expect(own).toMatchObject({ allowed: true, reason: 'granted', evaluated: { subject: { id: SUBJECT.id }, resource: { id: SUBJECT.id } } });
      const other = await service.simulate(ADMIN, { userId: SUBJECT.id, action: 'users:read', resourceId: OTHER_ID });
      expect(other).toMatchObject({ allowed: false, reason: 'no-matching-grant' });
    });

    it('reports a route-level decision as conditional', async () => {
      const { service } = setup();
      await expect(service.simulate(ADMIN, { userId: SUBJECT.id, action: 'users:read' })).resolves.toMatchObject({
        allowed: true,
        conditional: true,
        evaluated: { resource: null },
      });
    });

    it('applies environment overrides', async () => {
      // The actor's own check uses the real hour, so pin it outside the night policy.
      vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-03-02T09:00:00Z') });
      onTestFinished(() => void vi.useRealTimers());
      const night: CompiledPolicy = {
        id: 'p1',
        name: 'no-night-reads',
        effect: 'deny',
        actions: ['users:read'],
        condition: { attr: 'env.hour', op: 'gte', value: 20 },
        fields: null,
        valid: true,
      };
      const { service } = setup([night]);
      const late = await service.simulate(ADMIN, { userId: SUBJECT.id, action: 'users:read', resourceId: SUBJECT.id, environment: { hour: 21 } });
      expect(late).toMatchObject({ allowed: false, reason: 'denied-by-policy', deniedBy: ['policy:no-night-reads'], evaluated: { environment: { hour: 21 } } });
      const day = await service.simulate(ADMIN, { userId: SUBJECT.id, action: 'users:read', resourceId: SUBJECT.id, environment: { hour: 9 } });
      expect(day.allowed).toBe(true);
    });

    it('fills missing resource attributes with null and rejects unknown ones', async () => {
      const { service } = setup();
      const result = await service.simulate(ADMIN, { userId: SUBJECT.id, action: 'users:read', resource: { id: SUBJECT.id } });
      expect(result.evaluated.resource).toEqual({ id: SUBJECT.id, email: null, department: null, status: null, createdById: null });
      expect(result.allowed).toBe(true);
      await expect(service.simulate(ADMIN, { userId: SUBJECT.id, action: 'users:read', resource: { salary: 1 } })).rejects.toThrow('salary');
    });

    it('loads roles and policies by id and refuses other resource types', async () => {
      const { service, db } = setup();
      const policy = db.addPolicy('c0000000-0000-4000-8000-000000000001');
      await expect(service.simulate(ADMIN, { userId: SUBJECT.id, action: 'roles:read', resourceId: ROLE_ID })).resolves.toMatchObject({
        evaluated: { resource: { id: ROLE_ID, name: 'support', level: 150, isSystem: false } },
      });
      await expect(service.simulate(ADMIN, { userId: SUBJECT.id, action: 'policies:read', resourceId: policy.id })).resolves.toMatchObject({
        evaluated: { resource: { id: policy.id, effect: 'deny' } },
      });
      await expect(service.simulate(ADMIN, { userId: SUBJECT.id, action: 'audit-logs:read', resourceId: OTHER_ID })).rejects.toBeInstanceOf(
        BadRequestException,
      );
      await expect(service.simulate(ADMIN, { userId: SUBJECT.id, action: 'roles:read', resourceId: OTHER_ID })).rejects.toThrow('Resource not found');
    });

    it('answers 404 for unknown users and users the actor cannot see', async () => {
      const { service } = setup();
      await expect(service.simulate(ADMIN, { userId: 'a0000000-0000-4000-8000-0000000000ff', action: 'users:read' })).rejects.toBeInstanceOf(
        NotFoundException,
      );
      const auditor = actor('a0000000-0000-4000-8000-000000000009', 300, [grant('policies:simulate')]);
      await expect(service.simulate(auditor, { userId: SUBJECT.id, action: 'users:read' })).rejects.toBeInstanceOf(NotFoundException);
    });
  });
});

describe('what policy changes record for the audit trail', () => {
  it('create: the name and the definition in plain words', async () => {
    const { service, audits } = setup();
    await service.create(ADMIN, denyDelete);
    const entry = audits.at(-1)!;
    expect(entry.targetLabel).toBe('no-deletes');
    expect(entry.changes).toMatchObject({ effect: { from: null, to: 'Deny' }, enabled: { from: null, to: 'On' } });
  });

  it('update: only what changed, as On and Off', async () => {
    const { service, db, audits } = setup();
    const policy = db.addPolicy('c0000000-0000-4000-8000-000000000001');
    await service.update(ADMIN, policy.id, { enabled: false });
    expect(audits.at(-1)!.changes).toEqual({ enabled: { from: 'On', to: 'Off' } });
  });
});
