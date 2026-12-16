import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import type { PasswordHasher } from '@nestjs/authentication';
import type { SessionsService } from '../auth/sessions/sessions.service.js';
import { FindOperator, QueryFailedError, type DataSource } from 'typeorm';
import { AccessControlService } from '../access-control/access-control.service.js';
import type { Condition } from '../access-control/condition.js';
import type { PolicyStore } from '../access-control/policy-store.service.js';
import type { AuditEntry, AuditService } from '../audit/audit.service.js';
import type { AuthUser, Grant } from '../auth/auth-user.js';
import { RoleEntity } from '../roles/entities/role.entity.js';
import { UserEntity } from './entities/user.entity.js';
import { toUserResponse, UsersService } from './users.service.js';
import { primaryReadReplica } from '../database/read-replica.testing.js';
import type { RuntimeConfigService } from '../system/runtime-config.service.js';

const OWN_RECORD: Condition = { attr: 'resource.id', op: 'eq', value: { ref: 'subject.id' } };
const SAME_DEPARTMENT: Condition = { attr: 'resource.department', op: 'eq', value: { ref: 'subject.department' } };
const PASSWORD = 'Correct-Horse-9';

function role(id: string, name: string, level: number): RoleEntity {
  return { id, name, level, description: null, isSystem: true, createdAt: new Date(0), updatedAt: new Date(0), rowVersion: 1 } as RoleEntity;
}

const ROLES = {
  superAdmin: role('00000000-0000-4000-8000-000000001000', 'super_admin', 1000),
  admin: role('00000000-0000-4000-8000-000000000500', 'admin', 500),
  manager: role('00000000-0000-4000-8000-000000000200', 'manager', 200),
  user: role('00000000-0000-4000-8000-000000000100', 'user', 100),
};

function withGrants(base: RoleEntity, grants: Grant[]): RoleEntity {
  return {
    ...base,
    grants: grants.map((g) => ({ permission: { code: g.permission }, condition: g.condition, fields: g.fields })),
  } as RoleEntity;
}

function userEntity(id: string, roles: RoleEntity[], overrides: Partial<UserEntity> = {}): UserEntity {
  return {
    id,
    email: `${id.slice(0, 8)}@example.com`,
    firstName: 'First',
    lastName: 'Last',
    department: 'sales',
    status: 'active',
    failedLoginCount: 0,
    lockedUntil: null,
    lastLoginAt: null,
    passwordChangedAt: null,
    sessionsValidAfter: null,
    createdById: null,
    roles,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    deletedAt: null,
    rowVersion: 1,
    ...overrides,
  } as UserEntity;
}

function grant(permission: string, condition: Condition | null = null, fields: string[] | null = null): Grant {
  return { permission, condition, fields, role: 'test' };
}

function actorFrom(entity: UserEntity, grants: Grant[], isSuperAdmin = false): AuthUser {
  return {
    id: entity.id,
    email: entity.email,
    firstName: entity.firstName,
    lastName: entity.lastName,
    department: entity.department,
    status: entity.status,
    roles: (entity.roles ?? []).map((r) => ({ id: r.id, name: r.name, level: r.level })),
    level: Math.max(0, ...(entity.roles ?? []).map((r) => r.level)),
    isSuperAdmin,
    grants,
    mfa: false,
  };
}

function idsOf(value: unknown): string[] | undefined {
  return value instanceof FindOperator ? (value.value as string[]) : undefined;
}

class FakeDatabase {
  users = new Map<string, UserEntity>();
  roles = new Map<string, RoleEntity>(Object.values(ROLES).map((r) => [r.id, r]));
  updates: Record<string, unknown>[] = [];
  beforeUpdate?: () => void;
  insertError?: Error;
  transactions = 0;

  private clone(user: UserEntity): UserEntity {
    return { ...user, roles: [...(user.roles ?? [])] };
  }

  private repository(entity: unknown) {
    if (entity === UserEntity) {
      return {
        findOne: async ({ where }: { where: { id: string } }) => {
          const user = this.users.get(where.id);
          return user && !user.deletedAt ? this.clone(user) : null;
        },
        find: async ({ where }: { where: { id: unknown } }) =>
          (idsOf(where.id) ?? []).map((id) => this.users.get(id)).filter(Boolean).map((u) => this.clone(u!)),
        insert: async (row: UserEntity) => {
          if (this.insertError) throw this.insertError;
          this.users.set(row.id, { ...row, roles: [], createdAt: new Date(), updatedAt: new Date(), deletedAt: null, rowVersion: 1 });
        },
      };
    }
    if (entity === RoleEntity) {
      return {
        findOne: async ({ where }: { where: { name: string } }) => [...this.roles.values()].find((r) => r.name === where.name) ?? null,
        find: async ({ where }: { where?: { id: unknown } } = {}) =>
          where ? (idsOf(where.id) ?? []).map((i) => this.roles.get(i)).filter(Boolean) : [...this.roles.values()],
      };
    }
    throw new Error('unexpected repository');
  }

  private queryBuilder() {
    const state: { set?: Record<string, unknown>; id?: string; version?: number; of?: string } = {};
    const qb = {
      update: () => qb,
      set: (changes: Record<string, unknown>) => ((state.set = changes), qb),
      where: (_: string, params: { id: string }) => ((state.id = params.id), qb),
      andWhere: (_: string, params: { version: number }) => ((state.version = params.version), qb),
      execute: async () => {
        this.beforeUpdate?.();
        const row = this.users.get(state.id!);
        if (!row || row.rowVersion !== state.version) return { affected: 0 };
        Object.assign(row, state.set);
        row.rowVersion += 1;
        this.updates.push(state.set!);
        return { affected: 1 };
      },
      relation: () => qb,
      of: (id: string) => ((state.of = id), qb),
      addAndRemove: async (add: string[], remove: string[]) => {
        const row = this.users.get(state.of!)!;
        row.roles = [...(row.roles ?? []).filter((r) => !remove.includes(r.id)), ...add.map((id) => this.roles.get(id)!)];
      },
    };
    return qb;
  }

  dataSource(): DataSource {
    const manager = { getRepository: (e: unknown) => this.repository(e), createQueryBuilder: () => this.queryBuilder() };
    return {
      getRepository: (e: unknown) => this.repository(e),
      transaction: async (work: (m: typeof manager) => Promise<unknown>) => {
        this.transactions += 1;
        return work(manager);
      },
    } as unknown as DataSource;
  }
}

function setup() {
  const db = new FakeDatabase();
  const audits: { entry: AuditEntry; inTransaction: boolean }[] = [];
  const audit = { record: vi.fn(async (entry: AuditEntry, manager?: unknown) => void audits.push({ entry, inTransaction: !!manager })) };
  const store = { active: async () => [], invalidate: () => undefined } as unknown as PolicyStore;
  const access = new AccessControlService(store, audit as unknown as AuditService, { scheduleTimeZone: () => 'Asia/Manila' } as unknown as RuntimeConfigService);
  const hasher = { hash: vi.fn(async (p: string) => `hashed:${p}`) };
  const tokens = { revokeAll: vi.fn(async (_id: string, _reason: string) => undefined), list: vi.fn(async () => ({ items: [], nextCursor: null, serverTime: new Date().toISOString() })), terminateOne: vi.fn(async (_u: string, _s: string, _r: string) => ({ id: 's1', userAgent: 'Mozilla/5.0 (Windows NT 10.0) Chrome/120', browser: 'Chrome', os: 'Windows' }) as unknown) };
  const service = new UsersService(
    db.dataSource(),
    access,
    audit as unknown as AuditService,
    hasher as unknown as PasswordHasher,
    tokens as unknown as SessionsService,
    primaryReadReplica(db.dataSource()),
  );

  const add = (id: string, roles: RoleEntity[], overrides: Partial<UserEntity> = {}) => {
    const entity = userEntity(id, roles, overrides);
    db.users.set(id, entity);
    return entity;
  };
  const adminEntity = add('aaaaaaaa-0000-4000-8000-000000000001', [ROLES.admin]);
  const admin = actorFrom(adminEntity, [grant('users:*'), grant('roles:*')]);
  const managerEntity = add('bbbbbbbb-0000-4000-8000-000000000001', [ROLES.manager], { department: 'sales' });
  const manager = actorFrom(managerEntity, [
    grant('users:read', SAME_DEPARTMENT),
    grant('users:create', SAME_DEPARTMENT),
    grant('users:update', SAME_DEPARTMENT, ['firstName', 'lastName']),
    grant('users:manage-status', SAME_DEPARTMENT),
    grant('users:assign-roles', SAME_DEPARTMENT),
  ]);
  const plainEntity = add('cccccccc-0000-4000-8000-000000000001', [ROLES.user], { department: 'sales' });
  const plain = actorFrom(plainEntity, [grant('users:read', OWN_RECORD), grant('users:update', OWN_RECORD, ['firstName', 'lastName'])]);
  const otherSales = add('dddddddd-0000-4000-8000-000000000001', [ROLES.user], { department: 'sales' });
  const otherDept = add('eeeeeeee-0000-4000-8000-000000000001', [ROLES.user], { department: 'finance' });
  const peerAdmin = add('ffffffff-0000-4000-8000-000000000001', [ROLES.admin]);
  const superEntity = add('99999999-0000-4000-8000-000000000001', [ROLES.superAdmin]);
  const superAdmin = actorFrom(superEntity, [grant('*')], true);

  return { db, audit, audits, hasher, tokens, service, admin, manager, plain, otherSales, otherDept, peerAdmin, superAdmin, add };
}

describe('toUserResponse', () => {
  it('sorts roles by level and reports the lock state', () => {
    const now = new Date('2026-06-01T00:00:00Z');
    const locked = toUserResponse(userEntity('x', [ROLES.user, ROLES.admin], { lockedUntil: new Date('2026-06-02T00:00:00Z') }), now);
    expect(locked.roles.map((r) => r.name)).toEqual(['admin', 'user']);
    expect(locked.locked).toBe(true);
    expect(toUserResponse(userEntity('x', [], { lockedUntil: new Date('2026-05-01T00:00:00Z') }), now).locked).toBe(false);
  });

  it('never exposes the password hash', () => {
    const response = toUserResponse(userEntity('x', [], { passwordHash: 'secret' }));
    expect(response).not.toHaveProperty('passwordHash');
  });
});

describe('UsersService', () => {
  describe('get', () => {
    it('returns users inside the read scope', async () => {
      const { service, plain } = setup();
      await expect(service.get(plain, plain.id)).resolves.toMatchObject({ id: plain.id });
    });

    it('answers 404 for users outside the read scope', async () => {
      const { service, plain, otherSales, manager, otherDept } = setup();
      await expect(service.get(plain, otherSales.id)).rejects.toBeInstanceOf(NotFoundException);
      await expect(service.get(manager, otherDept.id)).rejects.toBeInstanceOf(NotFoundException);
      await expect(service.get(manager, otherSales.id)).resolves.toMatchObject({ id: otherSales.id });
    });

    it('answers 404 for unknown users', async () => {
      const { service, admin } = setup();
      await expect(service.get(admin, '12345678-0000-4000-8000-000000000000')).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('create', () => {
    const input = { email: 'new.person@example.com', password: PASSWORD, firstName: 'New', lastName: 'Person', status: 'active' as const };

    it('creates the user with the default role, a hashed password and an audit entry in the transaction', async () => {
      const { service, admin, db, audits, hasher } = setup();
      const created = await service.create(admin, input);
      expect(created).toMatchObject({ email: input.email, createdById: admin.id, roles: [{ name: 'user' }] });
      expect(hasher.hash).toHaveBeenCalledWith(PASSWORD);
      expect(db.users.get(created.id)?.passwordHash).toBe(`hashed:${PASSWORD}`);
      expect(audits).toContainEqual({
        entry: expect.objectContaining({ action: 'users:create', outcome: 'success', resourceId: created.id }),
        inTransaction: true,
      });
    });

    it('rejects a password that contains the email or name', async () => {
      const { service, admin } = setup();
      await expect(service.create(admin, { ...input, password: 'New.Person-Secure-1' })).rejects.toBeInstanceOf(ConflictException);
      await expect(service.create(admin, { ...input, password: 'Xx-Person-99!' })).rejects.toBeInstanceOf(ConflictException);
    });

    it('refuses roles at or above the actor level', async () => {
      const { service, admin } = setup();
      await expect(service.create(admin, { ...input, roleIds: [ROLES.admin.id] })).rejects.toBeInstanceOf(ForbiddenException);
      await expect(service.create(admin, { ...input, roleIds: [ROLES.manager.id] })).resolves.toMatchObject({ roles: [{ name: 'manager' }] });
    });

    it('never assigns super_admin, not even for a super admin', async () => {
      const { service, superAdmin } = setup();
      await expect(service.create(superAdmin, { ...input, roleIds: [ROLES.superAdmin.id] })).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('answers 404 for unknown roles', async () => {
      const { service, admin } = setup();
      await expect(service.create(admin, { ...input, roleIds: ['12345678-0000-4000-8000-000000000000'] })).rejects.toBeInstanceOf(NotFoundException);
    });

    it('lets a manager create users only in their own department', async () => {
      const { service, manager, audits } = setup();
      await expect(service.create(manager, { ...input, department: 'finance' })).rejects.toBeInstanceOf(ForbiddenException);
      expect(audits.at(-1)?.entry).toMatchObject({ action: 'users:create', outcome: 'denied' });
      await expect(service.create(manager, { ...input, department: 'sales' })).resolves.toMatchObject({ department: 'sales' });
    });

    it('does not give the default role when the actor does not outrank it', async () => {
      const { service, add } = setup();
      const weak = actorFrom(add('12121212-0000-4000-8000-000000000001', [ROLES.user]), [grant('users:*')]);
      const created = await service.create(weak, input);
      expect(created.roles).toEqual([]);
    });

    it('turns a unique violation into 409', async () => {
      const { service, admin, db } = setup();
      db.insertError = new QueryFailedError('INSERT', [], Object.assign(new Error('duplicate'), { code: '23505' }));
      await expect(service.create(admin, input)).rejects.toBeInstanceOf(ConflictException);
    });

    it('rethrows other errors', async () => {
      const { service, admin, db } = setup();
      db.insertError = new Error('connection lost');
      await expect(service.create(admin, input)).rejects.toThrow('connection lost');
    });
  });

  describe('update', () => {
    it('lets users change their own permitted fields', async () => {
      const { service, plain, db } = setup();
      const updated = await service.update(plain, plain.id, { firstName: 'Renamed' });
      expect(updated.firstName).toBe('Renamed');
      expect(db.updates).toEqual([{ firstName: 'Renamed' }]);
    });

    it('refuses fields outside the grant and audits the denial', async () => {
      const { service, plain, audits, db } = setup();
      await expect(service.update(plain, plain.id, { department: 'finance' })).rejects.toThrow('department');
      expect(audits.at(-1)?.entry).toMatchObject({ outcome: 'denied', details: { forbiddenFields: ['department'] } });
      expect(db.updates).toEqual([]);
    });

    it('ignores fields whose value does not change', async () => {
      const { service, plain, db } = setup();
      const result = await service.update(plain, plain.id, { department: 'sales', firstName: 'First' });
      expect(result.firstName).toBe('First');
      expect(db.transactions).toBe(0);
    });

    it('refuses users of an equal or higher level', async () => {
      const { service, admin, peerAdmin } = setup();
      await expect(service.update(admin, peerAdmin.id, { firstName: 'X' })).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('checks the record after the change as well', async () => {
      const { service, add } = setup();
      const deptAdminEntity = add('13131313-0000-4000-8000-000000000001', [ROLES.admin], { department: 'sales' });
      const deptAdmin = actorFrom(deptAdminEntity, [grant('users:read'), grant('users:update', SAME_DEPARTMENT)]);
      const target = add('14141414-0000-4000-8000-000000000001', [ROLES.user], { department: 'sales' });
      await expect(service.update(deptAdmin, target.id, { department: 'finance' })).rejects.toBeInstanceOf(ForbiddenException);
      await expect(service.update(deptAdmin, target.id, { lastName: 'Moved' })).resolves.toMatchObject({ lastName: 'Moved' });
    });

    it('answers 409 when the row changed concurrently', async () => {
      const { service, admin, otherSales, db } = setup();
      db.beforeUpdate = () => (db.users.get(otherSales.id)!.rowVersion += 1);
      await expect(service.update(admin, otherSales.id, { firstName: 'Late' })).rejects.toBeInstanceOf(ConflictException);
    });

    it('answers 409 when the new email is taken', async () => {
      const { service, admin, otherSales, db } = setup();
      db.beforeUpdate = () => {
        throw new QueryFailedError('UPDATE', [], Object.assign(new Error('duplicate'), { errno: 1062 }));
      };
      await expect(service.update(admin, otherSales.id, { email: 'taken@example.com' })).rejects.toThrow('already exists');
    });
  });

  describe('updateStatus', () => {
    it('refuses to act on the own account', async () => {
      const { service, admin } = setup();
      await expect(service.updateStatus(admin, admin.id, 'suspended')).rejects.toThrow('your own account');
    });

    it('suspends a user, ends their sessions and revokes refresh tokens', async () => {
      const { service, admin, otherSales, db, tokens } = setup();
      const result = await service.updateStatus(admin, otherSales.id, 'suspended');
      expect(result.status).toBe('suspended');
      expect(db.users.get(otherSales.id)!.sessionsValidAfter).toBeInstanceOf(Date);
      expect(tokens.revokeAll).toHaveBeenCalledWith(otherSales.id, 'suspended');
    });

    it('re-activating clears the lockout and keeps tokens', async () => {
      const { service, admin, add, db, tokens } = setup();
      const target = add('15151515-0000-4000-8000-000000000001', [ROLES.user], {
        status: 'suspended',
        failedLoginCount: 5,
        lockedUntil: new Date(Date.now() + 60_000),
      });
      await service.updateStatus(admin, target.id, 'active');
      expect(db.users.get(target.id)).toMatchObject({ status: 'active', failedLoginCount: 0, lockedUntil: null });
      expect(tokens.revokeAll).not.toHaveBeenCalled();
    });

    it('does nothing when the status is unchanged', async () => {
      const { service, admin, otherSales, db } = setup();
      await service.updateStatus(admin, otherSales.id, 'active');
      expect(db.transactions).toBe(0);
    });

    it('limits a manager to their department and to lower levels', async () => {
      const { service, manager, otherDept, otherSales, add } = setup();
      await expect(service.updateStatus(manager, otherDept.id, 'suspended')).rejects.toBeInstanceOf(NotFoundException);
      const peer = add('16161616-0000-4000-8000-000000000001', [ROLES.manager], { department: 'sales' });
      await expect(service.updateStatus(manager, peer.id, 'suspended')).rejects.toBeInstanceOf(ForbiddenException);
      await expect(service.updateStatus(manager, otherSales.id, 'suspended')).resolves.toMatchObject({ status: 'suspended' });
    });
  });

  describe('unlock and revokeSessions', () => {
    it('unlocks a locked user', async () => {
      const { service, admin, add, db } = setup();
      const target = add('17171717-0000-4000-8000-000000000001', [ROLES.user], { failedLoginCount: 9, lockedUntil: new Date(Date.now() + 60_000) });
      const result = await service.unlock(admin, target.id);
      expect(result.locked).toBe(false);
      expect(db.users.get(target.id)!.failedLoginCount).toBe(0);
    });

    it('revokes every session of a user', async () => {
      const { service, admin, otherSales, tokens, audits } = setup();
      await service.revokeSessions(admin, otherSales.id);
      expect(tokens.revokeAll).toHaveBeenCalledWith(otherSales.id, 'revoked_by_admin');
      expect(audits.at(-1)?.entry).toMatchObject({ action: 'users:revoke-sessions', outcome: 'success' });
    });

    it('refuses users without users:manage-status', async () => {
      const { service, plain, otherSales } = setup();
      await expect(service.revokeSessions(plain, otherSales.id)).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('sessions', () => {
    it('lists the sessions of a user in the actor scope', async () => {
      const { service, admin, otherSales, tokens } = setup();
      await service.listSessions(admin, otherSales.id, { include: 'ended', limit: 20 });
      expect(tokens.list).toHaveBeenCalledWith(otherSales.id, { includeEnded: true, cursor: undefined, limit: 20 });
    });

    it('hides the sessions of a user outside the read scope', async () => {
      const { service, plain, otherSales, tokens } = setup();
      await expect(service.listSessions(plain, otherSales.id, { limit: 20 })).rejects.toBeInstanceOf(NotFoundException);
      expect(tokens.list).not.toHaveBeenCalled();
    });

    it('ends one session and audits it', async () => {
      const { service, admin, otherSales, tokens, audits } = setup();
      await service.revokeSession(admin, otherSales.id, 'sid-12345678');
      expect(tokens.terminateOne).toHaveBeenCalledWith(otherSales.id, 'sid-12345678', 'revoked_by_admin');
      expect(audits.at(-1)?.entry).toMatchObject({
        action: 'users:revoke-session',
        resourceId: otherSales.id,
        details: { sessionId: 'sid-12345678', device: 'Chrome on Windows' },
      });
    });

    it('answers 404 for a session that is not open', async () => {
      const { service, admin, otherSales, tokens } = setup();
      tokens.terminateOne.mockResolvedValueOnce(null as unknown);
      await expect(service.revokeSession(admin, otherSales.id, 'sid-12345678')).rejects.toBeInstanceOf(NotFoundException);
    });

    it('refuses a peer and the actor\'s own account', async () => {
      const { service, admin, peerAdmin, tokens } = setup();
      await expect(service.revokeSession(admin, peerAdmin.id, 'sid-12345678')).rejects.toBeInstanceOf(ForbiddenException);
      await expect(service.revokeSession(admin, admin.id, 'sid-12345678')).rejects.toBeInstanceOf(ForbiddenException);
      expect(tokens.terminateOne).not.toHaveBeenCalled();
    });

    it('refuses an actor without users:revoke-sessions', async () => {
      const { service, manager, otherSales } = setup();
      await expect(service.revokeSession(manager, otherSales.id, 'sid-12345678')).rejects.toBeInstanceOf(ForbiddenException);
    });
  });

  describe('assignRoles', () => {
    it('replaces the role set', async () => {
      const { service, admin, otherSales } = setup();
      const result = await service.assignRoles(admin, otherSales.id, [ROLES.manager.id]);
      expect(result.roles.map((r) => r.name)).toEqual(['manager']);
    });

    it('accepts an empty set without falling back to the default role', async () => {
      const { service, admin, otherSales } = setup();
      await expect(service.assignRoles(admin, otherSales.id, [])).resolves.toMatchObject({ roles: [] });
    });

    it('refuses roles at or above the actor level', async () => {
      const { service, admin, otherSales } = setup();
      await expect(service.assignRoles(admin, otherSales.id, [ROLES.admin.id])).rejects.toBeInstanceOf(ForbiddenException);
      await expect(service.assignRoles(admin, otherSales.id, [ROLES.superAdmin.id])).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('refuses to change the own roles', async () => {
      const { service, admin } = setup();
      await expect(service.assignRoles(admin, admin.id, [ROLES.user.id])).rejects.toBeInstanceOf(ForbiddenException);
    });
  });

  describe('role assignment cannot escalate privileges', () => {
    const input = { email: 'new.person@example.com', password: PASSWORD, firstName: 'New', lastName: 'Person', status: 'active' as const };
    const SEEDED_USER = withGrants(ROLES.user, [grant('users:read', OWN_RECORD), grant('users:update', OWN_RECORD, ['firstName', 'lastName'])]);
    const POWERFUL = withGrants(role('00000000-0000-4000-8000-000000000050', 'powerful', 50), [grant('users:delete'), grant('audit-logs:read')]);

    function seeded() {
      const ctx = setup();
      ctx.db.roles.set(SEEDED_USER.id, SEEDED_USER);
      ctx.db.roles.set(POWERFUL.id, POWERFUL);
      return ctx;
    }

    it('refuses a lower-level role whose grants the actor does not hold', async () => {
      const { service, manager, otherSales } = seeded();
      await expect(service.create(manager, { ...input, department: 'sales', roleIds: [POWERFUL.id] })).rejects.toThrow(
        'users:delete, audit-logs:read',
      );
      await expect(service.assignRoles(manager, otherSales.id, [POWERFUL.id])).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('still lets a manager hand out the seeded user role', async () => {
      const { service, manager, otherSales } = seeded();
      await expect(service.create(manager, { ...input, department: 'sales' })).resolves.toMatchObject({ roles: [{ name: 'user' }] });
      await expect(service.assignRoles(manager, otherSales.id, [SEEDED_USER.id])).resolves.toMatchObject({ roles: [{ name: 'user' }] });
    });

    it('refuses wider fields or a dropped condition', async () => {
      const { service, manager, otherSales, db } = seeded();
      const widerFields = withGrants(role('00000000-0000-4000-8000-000000000051', 'wider', 51), [
        grant('users:update', SAME_DEPARTMENT, ['firstName', 'department']),
      ]);
      const unconditional = withGrants(role('00000000-0000-4000-8000-000000000052', 'everyone', 52), [grant('users:read')]);
      db.roles.set(widerFields.id, widerFields);
      db.roles.set(unconditional.id, unconditional);
      await expect(service.assignRoles(manager, otherSales.id, [widerFields.id])).rejects.toBeInstanceOf(ForbiddenException);
      await expect(service.assignRoles(manager, otherSales.id, [unconditional.id])).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('lets an admin who holds the grants assign the role, and a super admin assign anything below them', async () => {
      const { service, admin, superAdmin, otherSales } = seeded();
      await expect(service.assignRoles(admin, otherSales.id, [POWERFUL.id])).rejects.toThrow('audit-logs:read');
      await expect(service.assignRoles(superAdmin, otherSales.id, [POWERFUL.id])).resolves.toMatchObject({ roles: [{ name: 'powerful' }] });
    });

    it('creates the user without the default role when the actor does not hold its grants', async () => {
      const { service, add } = seeded();
      const narrow = actorFrom(add('18181818-0000-4000-8000-000000000001', [ROLES.manager], { department: 'sales' }), [
        grant('users:read', SAME_DEPARTMENT),
        grant('users:create', SAME_DEPARTMENT),
      ]);
      await expect(service.create(narrow, { ...input, department: 'sales' })).resolves.toMatchObject({ roles: [] });
    });
  });

  describe('assignableRoles', () => {
    const SEEDED_USER = withGrants(ROLES.user, [grant('users:read', OWN_RECORD), grant('users:update', OWN_RECORD, ['firstName', 'lastName'])]);
    const POWERFUL = withGrants(role('00000000-0000-4000-8000-000000000050', 'powerful', 50), [grant('users:delete')]);
    const AUDITOR = withGrants(role('00000000-0000-4000-8000-000000000300', 'auditor', 300), [grant('users:read')]);

    function seeded() {
      const ctx = setup();
      for (const r of [SEEDED_USER, POWERFUL, AUDITOR]) ctx.db.roles.set(r.id, r);
      return ctx;
    }

    it('shows a manager the user role but not a role with permissions they lack', async () => {
      const { service, manager } = seeded();
      expect((await service.assignableRoles(manager)).map((r) => r.name)).toEqual(['user']);
    });

    it('hides roles at or above level 500 from an admin', async () => {
      const { service, admin } = seeded();
      const roles = await service.assignableRoles(admin);
      expect(roles.map((r) => r.name)).toEqual(['auditor', 'manager', 'user', 'powerful']);
      expect(roles.every((r) => r.level < 500)).toBe(true);
    });

    it('lists everything below 1000 for a super admin, highest level first', async () => {
      const { service, superAdmin } = seeded();
      const roles = await service.assignableRoles(superAdmin);
      expect(roles.map((r) => r.name)).toEqual(['admin', 'auditor', 'manager', 'user', 'powerful']);
      expect(roles[0]).toEqual({ id: ROLES.admin.id, name: 'admin', description: null, level: 500 });
    });
  });

  describe('resetPassword', () => {
    it('stores the new hash, ends sessions and revokes tokens', async () => {
      const { service, admin, otherSales, db, tokens } = setup();
      await service.resetPassword(admin, otherSales.id, PASSWORD);
      const stored = db.users.get(otherSales.id)!;
      expect(stored.passwordHash).toBe(`hashed:${PASSWORD}`);
      expect(stored.sessionsValidAfter).toEqual(stored.passwordChangedAt);
      expect(tokens.revokeAll).toHaveBeenCalledWith(otherSales.id, 'password_changed');
    });

    it("rejects a password containing the target's identity", async () => {
      const { service, admin, otherSales } = setup();
      await expect(service.resetPassword(admin, otherSales.id, `${otherSales.email.split('@')[0]}-Aa1!`)).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe('remove', () => {
    it('soft deletes, frees the email, drops roles and revokes tokens', async () => {
      const { service, admin, otherSales, db, tokens } = setup();
      db.users.get(otherSales.id)!.phone = '+639171234567';
      await service.remove(admin, otherSales.id);
      const stored = db.users.get(otherSales.id)!;
      expect(stored).toMatchObject({ email: `deleted+${otherSales.id}@deleted.invalid`, status: 'suspended', roles: [], phone: null, phoneVerifiedAt: null });
      expect(stored.deletedAt).toBeInstanceOf(Date);
      expect(tokens.revokeAll).toHaveBeenCalledWith(otherSales.id, 'suspended');
      await expect(service.get(admin, otherSales.id)).rejects.toBeInstanceOf(NotFoundException);
    });

    it('refuses a peer of the same level', async () => {
      const { service, admin, peerAdmin } = setup();
      await expect(service.remove(admin, peerAdmin.id)).rejects.toBeInstanceOf(ForbiddenException);
    });
  });
});

describe('what each change records for the audit trail', () => {
  it('update: only the changed fields, before and after, with the person as they were named', async () => {
    const { service, admin, otherSales, audits } = setup();
    await service.update(admin, otherSales.id, { department: 'marketing', firstName: 'First' });
    const entry = audits.at(-1)!.entry;
    expect(entry.action).toBe('users:update');
    expect(entry.changes).toEqual({ department: { from: 'sales', to: 'marketing' } });
    expect(entry.targetLabel).toBe(`First Last (${otherSales.email})`);
  });

  it('status: from and to', async () => {
    const { service, admin, otherSales, audits } = setup();
    await service.updateStatus(admin, otherSales.id, 'suspended');
    expect(audits.at(-1)!.entry).toMatchObject({ action: 'users:manage-status', changes: { status: { from: 'active', to: 'suspended' } } });
  });

  it('roles: role names, never ids', async () => {
    const { service, admin, otherSales, audits } = setup();
    await service.assignRoles(admin, otherSales.id, [ROLES.manager.id]);
    const changes = audits.at(-1)!.entry.changes!;
    expect(changes.roles).toEqual({ from: ['user'], to: ['manager'] });
    expect(JSON.stringify(changes)).not.toContain(ROLES.manager.id);
  });

  it('reset password: that it changed, never the password or its hash', async () => {
    const { service, admin, otherSales, audits } = setup();
    await service.resetPassword(admin, otherSales.id, PASSWORD);
    const entry = audits.at(-1)!.entry;
    expect(entry.changes).toEqual({ password: { from: 'previous', to: 'new' } });
    expect(entry.targetLabel).toContain(otherSales.email);
    expect(JSON.stringify(entry)).not.toContain(PASSWORD);
  });

  it('create: what the new account starts with', async () => {
    const { service, admin, audits } = setup();
    await service.create(admin, { email: 'new.person@example.com', password: PASSWORD, firstName: 'New', lastName: 'Person', status: 'active' });
    const entry = audits.at(-1)!.entry;
    expect(entry.targetLabel).toBe('New Person (new.person@example.com)');
    expect(entry.changes).toMatchObject({ status: { from: null, to: 'active' }, roles: { from: [], to: ['user'] } });
  });

  it('delete: the account as it was named, and its status', async () => {
    const { service, admin, otherSales, audits } = setup();
    const email = otherSales.email;
    await service.remove(admin, otherSales.id);
    expect(audits.at(-1)!.entry).toMatchObject({ action: 'users:delete', changes: { status: { from: 'active', to: 'deleted' } }, targetLabel: `First Last (${email})` });
  });
});
