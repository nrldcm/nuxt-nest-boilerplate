import type { ConfigService } from '@nestjs/config';
import type { DataSource } from 'typeorm';
import type { Env } from '../config/env.js';
import { RoleEntity } from '../roles/entities/role.entity.js';
import { UserEntity } from '../users/entities/user.entity.js';
import { AuthUserLoader } from './auth-user.loader.js';
import { RoleCatalog } from './role-catalog.service.js';

const role = (name: string, level: number, isSystem: boolean, grants: unknown[] = []) => ({ id: `${name}-id`, name, level, isSystem, grants });
const grant = (code: string | null, condition: unknown = null, fields: string[] | null = null) => ({
  permission: code ? { id: `${code}-id`, code } : null,
  condition,
  fields,
});

type FakeRole = ReturnType<typeof role>;

function fakeDatabase(user: unknown, roleRows: FakeRole[]) {
  const state = { user, roles: roleRows };
  const queryBuilder = {
    leftJoin: vi.fn(() => queryBuilder),
    select: vi.fn((_columns: string[]) => queryBuilder),
    where: vi.fn(() => queryBuilder),
    getOne: vi.fn(async () => state.user),
  };
  const findRoles = vi.fn(async () => state.roles);
  const dataSource = {
    getRepository: vi.fn((entity: unknown) => {
      if (entity === UserEntity) return { createQueryBuilder: () => queryBuilder };
      if (entity === RoleEntity) return { find: findRoles };
      throw new Error('unexpected repository');
    }),
  } as unknown as DataSource;
  return { state, queryBuilder, findRoles, dataSource };
}

function setup(user: unknown, roleRows: FakeRole[] = [], ttl = 60_000) {
  const db = fakeDatabase(user, roleRows);
  const config = { get: () => ttl } as unknown as ConfigService<Env, true>;
  const catalog = new RoleCatalog(db.dataSource, config);
  return { ...db, catalog, loader: new AuthUserLoader(db.dataSource, catalog) };
}

const withRoles = (...ids: string[]) => ({ ...baseUser, roles: ids.map((id) => ({ id })) });

const baseUser = {
  id: 'u1',
  email: 'ana@example.com',
  firstName: 'Ana',
  lastName: 'Reyes',
  department: 'finance',
  status: 'active',
  sessionsValidAfter: null,
};

describe('AuthUserLoader', () => {
  it('returns null for unknown or deleted users', async () => {
    const { loader, queryBuilder } = setup(null);
    await expect(loader.load('missing')).resolves.toBeNull();
    expect(queryBuilder.where).toHaveBeenCalledWith('u.id = :id', { id: 'missing' });
  });

  it('reads only the user columns and role ids it needs', async () => {
    const { loader, queryBuilder } = setup(withRoles());
    await loader.load('u1');
    expect(queryBuilder.leftJoin).toHaveBeenCalledWith('u.roles', 'r');
    expect(queryBuilder.select).toHaveBeenCalledWith(
      expect.arrayContaining(['u.id', 'u.status', 'u.sessionsValidAfter', 'r.id']),
    );
    expect(queryBuilder.select.mock.calls[0]![0]).not.toContain('u.passwordHash');
  });

  it('flattens roles into grants and computes the highest level', async () => {
    const condition = { attr: 'resource.id', op: 'eq', value: { ref: 'subject.id' } };
    const { loader } = setup(withRoles('user-id', 'auditor-id'), [
      role('user', 100, true, [grant('users:read', condition), grant('users:update', condition, ['firstName'])]),
      role('auditor', 300, true, [grant('audit-logs:read')]),
      role('admin', 500, true, [grant('users:*')]),
    ]);
    const loaded = await loader.load('u1', true);
    expect(loaded!.user).toEqual({
      id: 'u1',
      email: 'ana@example.com',
      firstName: 'Ana',
      lastName: 'Reyes',
      department: 'finance',
      status: 'active',
      roles: [
        { id: 'user-id', name: 'user', level: 100 },
        { id: 'auditor-id', name: 'auditor', level: 300 },
      ],
      level: 300,
      isSuperAdmin: false,
      grants: [
        { permission: 'users:read', condition, fields: null, role: 'user' },
        { permission: 'users:update', condition, fields: ['firstName'], role: 'user' },
        { permission: 'audit-logs:read', condition: null, fields: null, role: 'auditor' },
      ],
      mfa: true,
    });
  });

  it('defaults mfa to false', async () => {
    const { loader } = setup(withRoles());
    expect((await loader.load('u1'))!.user.mfa).toBe(false);
  });

  it('gives a user without roles level 0 and no grants', async () => {
    const { loader } = setup({ ...baseUser, roles: undefined });
    expect((await loader.load('u1'))!.user).toMatchObject({ roles: [], level: 0, grants: [], isSuperAdmin: false });
  });

  it('skips grants whose permission row is missing', async () => {
    const { loader } = setup(withRoles('custom-id'), [role('custom', 50, false, [grant(null), grant('roles:read')])]);
    expect((await loader.load('u1'))!.user.grants.map((g) => g.permission)).toEqual(['roles:read']);
  });

  it('recognizes only the built-in super_admin role', async () => {
    const builtIn = setup(withRoles('super_admin-id'), [role('super_admin', 1000, true)]);
    expect((await builtIn.loader.load('u1'))!.user.isSuperAdmin).toBe(true);
    const impostor = setup(withRoles('super_admin-id'), [role('super_admin', 999, false)]);
    expect((await impostor.loader.load('u1'))!.user.isSuperAdmin).toBe(false);
  });

  it('returns sessionsValidAfter', async () => {
    const at = new Date('2026-01-01T00:00:00Z');
    const { loader } = setup({ ...baseUser, roles: [], sessionsValidAfter: at });
    expect((await loader.load('u1'))!.sessionsValidAfter).toBe(at);
  });

  it('serves grants from the cache within the TTL', async () => {
    const { loader, findRoles } = setup(withRoles('user-id'), [role('user', 100, true, [grant('users:read')])]);
    await loader.load('u1');
    await loader.load('u1');
    expect(findRoles).toHaveBeenCalledTimes(1);
  });

  it('sees grant changes right after the catalog is invalidated', async () => {
    const { loader, catalog, state } = setup(withRoles('user-id'), [role('user', 100, true, [grant('users:read')])]);
    expect((await loader.load('u1'))!.user.grants.map((g) => g.permission)).toEqual(['users:read']);
    state.roles = [role('user', 100, true, [grant('users:read'), grant('roles:read')])];
    catalog.invalidate();
    expect((await loader.load('u1'))!.user.grants.map((g) => g.permission)).toEqual(['users:read', 'roles:read']);
  });

  it('reloads the catalog when the user holds a role it has not seen yet', async () => {
    const { loader, state, findRoles } = setup(withRoles('user-id'), [role('user', 100, true)]);
    await loader.load('u1');
    state.roles = [role('user', 100, true), role('custom', 50, false, [grant('roles:read')])];
    state.user = withRoles('user-id', 'custom-id');
    const { user } = (await loader.load('u1'))!;
    expect(user.roles.map((r) => r.name)).toEqual(['user', 'custom']);
    expect(findRoles).toHaveBeenCalledTimes(2);
  });

  it('ignores a role that no longer exists', async () => {
    const { loader } = setup(withRoles('user-id', 'gone-id'), [role('user', 100, true)]);
    expect((await loader.load('u1'))!.user.roles.map((r) => r.name)).toEqual(['user']);
  });
});

describe('RoleCatalog', () => {
  it('shares one load between concurrent callers', async () => {
    const { catalog, findRoles } = setup(null, [role('user', 100, true)]);
    await Promise.all([catalog.roles(), catalog.roles(), catalog.roles()]);
    expect(findRoles).toHaveBeenCalledTimes(1);
  });

  it('does not cache a load that an invalidation overtook', async () => {
    const { catalog, state, findRoles } = setup(null, [role('user', 100, true)]);
    let release!: () => void;
    findRoles.mockImplementationOnce(async () => {
      const stale = state.roles;
      await new Promise<void>((resolve) => (release = resolve));
      return stale;
    });
    const pending = catalog.roles();
    await Promise.resolve();
    state.roles = [role('user', 100, true, [grant('users:read')])];
    catalog.invalidate();
    release();
    await pending;
    const fresh = await catalog.roles();
    expect(fresh.get('user-id')!.grants.map((g) => g.permission)).toEqual(['users:read']);
  });

  it('reloads every time when the TTL is 0', async () => {
    const { catalog, findRoles } = setup(null, [role('user', 100, true)], 0);
    await catalog.roles();
    await catalog.roles();
    expect(findRoles).toHaveBeenCalledTimes(2);
  });
});
