import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { FindOperator, QueryFailedError, type DataSource } from 'typeorm';
import { AccessControlService } from '../access-control/access-control.service.js';
import type { Condition } from '../access-control/condition.js';
import { PERMISSION_CODES } from '../access-control/permissions.js';
import type { PolicyStore } from '../access-control/policy-store.service.js';
import type { AuditEntry, AuditService } from '../audit/audit.service.js';
import type { AuthUser, Grant } from '../auth/auth-user.js';
import { UserEntity } from '../users/entities/user.entity.js';
import { PermissionEntity } from './entities/permission.entity.js';
import { RoleGrantEntity } from './entities/role-grant.entity.js';
import { RoleEntity } from './entities/role.entity.js';
import { RolesService } from './roles.service.js';
import { primaryReadReplica } from '../database/read-replica.testing.js';
import type { RuntimeConfigService } from '../system/runtime-config.service.js';

const LOWER_LEVEL: Condition = { attr: 'resource.level', op: 'lt', value: { ref: 'subject.level' } };

function grant(permission: string, condition: Condition | null = null, fields: string[] | null = null): Grant {
  return { permission, condition, fields, role: 'test' };
}

function actor(level: number, grants: Grant[], isSuperAdmin = false): AuthUser {
  return {
    id: '0a0a0a0a-0000-4000-8000-000000000001',
    email: 'actor@example.com',
    firstName: 'Act',
    lastName: 'Or',
    department: null,
    status: 'active',
    roles: [],
    level,
    isSuperAdmin,
    grants,
    mfa: false,
  };
}

const ADMIN = actor(500, [grant('users:*'), grant('roles:*'), grant('permissions:read')]);
const SUPER = actor(1000, [grant('*')], true);
const ROLE_READER = actor(200, [grant('roles:read', LOWER_LEVEL)]);

interface StoredRole extends RoleEntity {
  assignedTo: number;
}

class FakeDatabase {
  roles = new Map<string, StoredRole>();
  grants: RoleGrantEntity[] = [];
  permissions: PermissionEntity[] = [{ id: 'p-users-read', code: 'users:read', description: 'View users' } as PermissionEntity];
  insertError?: Error;
  beforeUpdate?: () => void;

  addRole(id: string, name: string, level: number, isSystem = false, assignedTo = 0): StoredRole {
    const role = { id, name, level, isSystem, description: null, createdAt: new Date(0), updatedAt: new Date(0), rowVersion: 1, assignedTo } as StoredRole;
    this.roles.set(id, role);
    return role;
  }

  private withGrants(role: StoredRole): RoleEntity {
    const grants = this.grants
      .filter((g) => g.roleId === role.id)
      .map((g) => ({ ...g, permission: this.permissions.find((p) => p.id === g.permissionId) }));
    return { ...role, grants } as RoleEntity;
  }

  private repository(entity: unknown) {
    if (entity === RoleEntity) {
      return {
        findOne: async ({ where }: { where: { id: string } }) => {
          const role = this.roles.get(where.id);
          return role ? this.withGrants(role) : null;
        },
        find: async ({ where }: { where: { id: FindOperator<string[]> } }) =>
          (where.id.value as unknown as string[]).map((id) => this.withGrants(this.roles.get(id)!)),
        insert: async (row: RoleEntity) => {
          if (this.insertError) throw this.insertError;
          this.addRole(row.id, row.name, row.level, row.isSystem);
          this.roles.get(row.id)!.description = row.description;
        },
        delete: async ({ id }: { id: string }) => void this.roles.delete(id),
        createQueryBuilder: () => {
          let none = false;
          const qb = {
            andWhere: (sql: string) => ((none ||= sql === '1=0'), qb),
            select: () => qb,
            getRawMany: async () => (none ? [] : [...this.roles.keys()].map((id) => ({ id }))),
          };
          return qb;
        },
      };
    }
    if (entity === RoleGrantEntity) {
      return {
        insert: async (rows: RoleGrantEntity[]) => void this.grants.push(...rows),
        delete: async ({ roleId }: { roleId: string }) => void (this.grants = this.grants.filter((g) => g.roleId !== roleId)),
      };
    }
    if (entity === PermissionEntity) {
      return {
        findBy: async ({ code }: { code: FindOperator<string[]> }) =>
          this.permissions.filter((p) => (code.value as unknown as string[]).includes(p.code)),
        insert: async (rows: PermissionEntity[]) => void this.permissions.push(...rows),
      };
    }
    if (entity === UserEntity) {
      return {
        createQueryBuilder: () => {
          let roleId = '';
          const qb = {
            innerJoin: (_: string, __: string, ___: string, params: { id: string }) => ((roleId = params.id), qb),
            getCount: async () => this.roles.get(roleId)?.assignedTo ?? 0,
          };
          return qb;
        },
      };
    }
    throw new Error('unexpected repository');
  }

  dataSource(): DataSource {
    const manager = {
      getRepository: (e: unknown) => this.repository(e),
      createQueryBuilder: () => {
        const state: { set?: Partial<RoleEntity>; id?: string; version?: number } = {};
        const qb = {
          update: () => qb,
          set: (changes: Partial<RoleEntity>) => ((state.set = changes), qb),
          where: (_: string, p: { id: string }) => ((state.id = p.id), qb),
          andWhere: (_: string, p: { version: number }) => ((state.version = p.version), qb),
          execute: async () => {
            this.beforeUpdate?.();
            const row = this.roles.get(state.id!);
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

function setup() {
  const db = new FakeDatabase();
  const audits: AuditEntry[] = [];
  const audit = { record: vi.fn(async (entry: AuditEntry) => void audits.push(entry)) } as unknown as AuditService;
  const store = { active: async () => [], invalidate: () => undefined } as unknown as PolicyStore;
  const service = new RolesService(db.dataSource(), new AccessControlService(store, audit, { scheduleTimeZone: () => 'Asia/Manila' } as unknown as RuntimeConfigService), audit, primaryReadReplica(db.dataSource()));
  const system = db.addRole('5a5a5a5a-0000-4000-8000-000000000001', 'user', 100, true);
  const custom = db.addRole('5b5b5b5b-0000-4000-8000-000000000001', 'support', 150);
  const high = db.addRole('5c5c5c5c-0000-4000-8000-000000000001', 'director', 600);
  return { db, audits, service, system, custom, high };
}

describe('RolesService', () => {
  it('lists the permission catalog', () => {
    const { service } = setup();
    expect(service.permissions().map((p) => p.code)).toEqual(PERMISSION_CODES.filter((code) => !['system:config:read', 'system:config:write', 'system:restart'].includes(code)));
    expect(service.permissions().every((p) => p.description.length > 0)).toBe(true);
  });

  it('lists the system console permissions only when the console is on', () => {
    const { service } = setup();
    vi.stubEnv('SYSTEM_CONSOLE_ENABLED', 'true');
    try {
      expect(service.permissions().map((p) => p.code)).toEqual([...PERMISSION_CODES]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  describe('list and get', () => {
    it('lists every role for an unconditional reader', async () => {
      const { service } = setup();
      expect((await service.list(SUPER)).map((r) => r.name).sort()).toEqual(['director', 'support', 'user']);
    });

    it('lists nothing without roles:read', async () => {
      const { service } = setup();
      expect(await service.list(actor(100, []))).toEqual([]);
    });

    it('answers 404 for roles outside the read scope', async () => {
      const { service, high, custom } = setup();
      await expect(service.get(ROLE_READER, high.id)).rejects.toBeInstanceOf(NotFoundException);
      await expect(service.get(ROLE_READER, custom.id)).resolves.toMatchObject({ name: 'support' });
    });
  });

  describe('create', () => {
    const input = { name: 'helpdesk', level: 120, grants: [{ permission: 'users:read' }, { permission: 'roles:read' }] };

    it('creates the role, its grants and missing permission rows', async () => {
      const { service, db, audits } = setup();
      const role = await service.create(ADMIN, input);
      expect(role).toMatchObject({ name: 'helpdesk', level: 120, isSystem: false });
      expect(role.grants.map((g) => g.permission)).toEqual(['roles:read', 'users:read']);
      expect(db.permissions.map((p) => p.code)).toContain('roles:read');
      expect(audits.at(-1)).toMatchObject({ action: 'roles:create', outcome: 'success' });
    });

    it('reserves the super_admin name', async () => {
      const { service } = setup();
      await expect(service.create(SUPER, { ...input, name: 'super_admin' })).rejects.toBeInstanceOf(ConflictException);
    });

    it('keeps levels below the actor', async () => {
      const { service } = setup();
      await expect(service.create(ADMIN, { ...input, level: 500 })).rejects.toBeInstanceOf(ForbiddenException);
      await expect(service.create(ADMIN, { ...input, level: 499 })).resolves.toBeDefined();
    });

    it('refuses to delegate permissions the actor does not hold', async () => {
      const { service } = setup();
      await expect(service.create(ADMIN, { ...input, grants: [{ permission: 'policies:read' }] })).rejects.toThrow('policies:read');
      await expect(service.create(ADMIN, { ...input, grants: [{ permission: '*' }] })).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('refuses to delegate permissions held only conditionally', async () => {
      const { service } = setup();
      const manager = actor(200, [grant('roles:create'), grant('users:read', { attr: 'resource.department', op: 'eq', value: { ref: 'subject.department' } })]);
      await expect(service.create(manager, { ...input, level: 50, grants: [{ permission: 'users:read' }] })).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('lets a super admin delegate anything', async () => {
      const { service } = setup();
      await expect(service.create(SUPER, { ...input, grants: [{ permission: '*' }] })).resolves.toMatchObject({ grants: [{ permission: '*' }] });
    });

    it('validates grant conditions and fields', async () => {
      const { service } = setup();
      await expect(
        service.create(ADMIN, { ...input, grants: [{ permission: 'users:read', condition: { attr: 'resource.level', op: 'eq', value: 1 } }] }),
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(service.create(ADMIN, { ...input, grants: [{ permission: 'users:read', fields: ['email'] }] })).rejects.toBeInstanceOf(
        BadRequestException,
      );
      await expect(service.create(ADMIN, { ...input, grants: [{ permission: 'users:update', fields: ['passwordHash'] }] })).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('needs roles:create', async () => {
      const { service } = setup();
      await expect(service.create(actor(500, [grant('users:read')]), { ...input, grants: [{ permission: 'users:read' }] })).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    });

    it('turns a unique violation into 409', async () => {
      const { service, db } = setup();
      db.insertError = new QueryFailedError('INSERT', [], Object.assign(new Error('dup'), { number: 2627 }));
      await expect(service.create(ADMIN, input)).rejects.toThrow('already exists');
    });
  });

  describe('update', () => {
    it('updates a custom role', async () => {
      const { service, custom } = setup();
      await expect(service.update(ADMIN, custom.id, { level: 160, description: 'Support' })).resolves.toMatchObject({ level: 160, description: 'Support' });
    });

    it('refuses built-in roles', async () => {
      const { service, system } = setup();
      await expect(service.update(SUPER, system.id, { description: 'x' })).rejects.toThrow('Built-in roles');
    });

    it('refuses roles at or above the actor level and raising a role to it', async () => {
      const { service, high, custom } = setup();
      await expect(service.update(ADMIN, high.id, { description: 'x' })).rejects.toBeInstanceOf(ForbiddenException);
      await expect(service.update(ADMIN, custom.id, { level: 500 })).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('answers 409 on a concurrent change', async () => {
      const { service, custom, db } = setup();
      db.beforeUpdate = () => (db.roles.get(custom.id)!.rowVersion += 1);
      await expect(service.update(ADMIN, custom.id, { level: 140 })).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe('replaceGrants', () => {
    it('replaces every grant', async () => {
      const { service, custom } = setup();
      await service.replaceGrants(ADMIN, custom.id, [{ permission: 'users:read' }]);
      const role = await service.replaceGrants(ADMIN, custom.id, [{ permission: 'roles:read' }]);
      expect(role.grants.map((g) => g.permission)).toEqual(['roles:read']);
    });

    it('checks delegation', async () => {
      const { service, custom } = setup();
      await expect(service.replaceGrants(ADMIN, custom.id, [{ permission: 'policies:*' }])).rejects.toBeInstanceOf(ForbiddenException);
    });
  });

  describe('remove', () => {
    it('deletes an unassigned custom role', async () => {
      const { service, custom, db, audits } = setup();
      await service.remove(ADMIN, custom.id);
      expect(db.roles.has(custom.id)).toBe(false);
      expect(audits.at(-1)).toMatchObject({ action: 'roles:delete', details: { name: 'support' } });
    });

    it('answers 409 while users hold the role', async () => {
      const { service, db } = setup();
      const assigned = db.addRole('5d5d5d5d-0000-4000-8000-000000000001', 'busy', 110, false, 3);
      await expect(service.remove(ADMIN, assigned.id)).rejects.toThrow('3 user(s)');
    });

    it('refuses built-in roles', async () => {
      const { service, system } = setup();
      await expect(service.remove(SUPER, system.id)).rejects.toBeInstanceOf(ForbiddenException);
    });
  });
});

describe('what role changes record for the audit trail', () => {
  it('create: the name, and the permissions in plain words', async () => {
    const { service, audits } = setup();
    await service.create(ADMIN, { name: 'helpdesk', level: 120, grants: [{ permission: 'users:read' }, { permission: 'roles:read' }] });
    const entry = audits.at(-1)!;
    expect(entry.targetLabel).toBe('helpdesk');
    expect(entry.changes!.level).toEqual({ from: null, to: 120 });
    expect(entry.changes!.permissions).toEqual({ from: [], to: ['View roles', 'View users'] });
  });

  it('update: only what changed, with the role as it was named', async () => {
    const { service, custom, audits } = setup();
    await service.update(ADMIN, custom.id, { level: 160 });
    const entry = audits.at(-1)!;
    expect(entry.targetLabel).toBe(custom.name);
    expect(Object.keys(entry.changes!)).toEqual(['level']);
    expect(entry.changes!.level!.to).toBe(160);
  });

  it('grants: before and after as permission names, never ids or codes', async () => {
    const { service, custom, audits } = setup();
    await service.replaceGrants(ADMIN, custom.id, [{ permission: 'users:read' }]);
    await service.replaceGrants(ADMIN, custom.id, [{ permission: 'roles:read' }]);
    const entry = audits.at(-1)!;
    expect(entry.changes!.permissions).toEqual({ from: ['View users'], to: ['View roles'] });
    expect(JSON.stringify(entry.changes)).not.toContain('users:read');
  });

  it('delete: the role name stays on the entry', async () => {
    const { service, custom, audits } = setup();
    await service.remove(ADMIN, custom.id);
    expect(audits.at(-1)).toMatchObject({ action: 'roles:delete', targetLabel: 'support' });
  });
});
