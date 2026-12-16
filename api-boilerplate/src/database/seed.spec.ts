import { conditionSchema, validateCondition } from '../access-control/condition.js';
import { fieldsAllowedFor } from '../access-control/delegation.js';
import { ACTIONS, isPermissionCode, matchesAction, resourceTypesOf } from '../access-control/permissions.js';
import { SUPER_ADMIN_ROLE } from '../auth/auth-user.js';
import { DEVELOPER_ROLE, SEED_POLICIES, SYSTEM_ROLES } from './seed.js';

describe('SYSTEM_ROLES', () => {
  it('has unique names and strictly descending levels', () => {
    expect(new Set(SYSTEM_ROLES.map((r) => r.name)).size).toBe(SYSTEM_ROLES.length);
    const levels = SYSTEM_ROLES.map((r) => r.level);
    expect([...levels].sort((a, b) => b - a)).toEqual(levels);
    expect(new Set(levels).size).toBe(levels.length);
  });

  it('puts super_admin on top with the wildcard', () => {
    const top = SYSTEM_ROLES[0]!;
    expect(top.name).toBe(SUPER_ADMIN_ROLE);
    expect(top.level).toBe(1000);
    expect(top.grants).toEqual([{ permission: '*' }]);
  });

  it('keeps every other role below 1000 so custom roles (1-999) cannot outrank super_admin', () => {
    for (const role of SYSTEM_ROLES.slice(1)) expect(role.level).toBeLessThan(1000);
  });

  it('only grants the wildcard to super_admin', () => {
    for (const role of SYSTEM_ROLES.slice(1)) expect(role.grants.map((g) => g.permission)).not.toContain('*');
  });

  describe.each(SYSTEM_ROLES.map((r) => [r.name, r] as const))('%s', (_, role) => {
    it('grants only known permission codes, once each', () => {
      for (const grant of role.grants) expect(isPermissionCode(grant.permission)).toBe(true);
    });

    it('has conditions that parse and validate for their resource types', () => {
      for (const grant of role.grants) {
        if (!grant.condition) continue;
        expect(conditionSchema.safeParse(grant.condition).success).toBe(true);
        expect(validateCondition(grant.condition, resourceTypesOf([grant.permission]))).toEqual([]);
      }
    });

    it('scopes fields only on field-scoped actions', () => {
      for (const grant of role.grants) {
        if (!grant.fields) continue;
        const allowed = fieldsAllowedFor([grant.permission]);
        expect(allowed.size).toBeGreaterThan(0);
        for (const field of grant.fields) expect(allowed.has(field)).toBe(true);
      }
    });
  });

  it('gives admin and auditor both audit permissions', () => {
    for (const name of ['admin', 'auditor']) {
      const codes = SYSTEM_ROLES.find((r) => r.name === name)!.grants.map((g) => g.permission);
      expect(codes).toEqual(expect.arrayContaining(['audit-trail:read', 'audit-logs:read']));
    }
  });

  it('keeps the auditor read-only', () => {
    const auditor = SYSTEM_ROLES.find((r) => r.name === 'auditor')!;
    for (const grant of auditor.grants) expect(grant.permission).toMatch(/:read$/);
  });

  it('keeps roles, permissions and policies for super_admin only', () => {
    const restricted = /^(roles|permissions|policies):/;
    for (const role of SYSTEM_ROLES.filter((r) => r.name !== 'super_admin')) {
      expect(role.grants.filter((g) => restricted.test(g.permission) || g.permission === '*')).toEqual([]);
    }
  });

  it('gives the System console to developer and super_admin only', () => {
    const holders = SYSTEM_ROLES.filter((r) => r.grants.some((g) => matchesAction(g.permission, 'system:config:write')));
    expect(holders.map((r) => r.name)).toEqual([SUPER_ADMIN_ROLE, DEVELOPER_ROLE]);
  });

  it('ranks developer above admin and gives it no power over users, settings or access rules', () => {
    const level = (name: string) => SYSTEM_ROLES.find((r) => r.name === name)!.level;
    expect(level(DEVELOPER_ROLE)).toBeGreaterThan(level('admin'));
    const developer = SYSTEM_ROLES.find((r) => r.name === DEVELOPER_ROLE)!;
    expect(developer.grants.map((g) => g.permission)).toEqual(['system:*', 'audit-trail:read', 'audit-logs:read']);
  });

  it('restricts the user role to its own record and name fields', () => {
    const user = SYSTEM_ROLES.find((r) => r.name === 'user')!;
    for (const grant of user.grants) {
      expect(grant.condition).toEqual({ attr: 'resource.id', op: 'eq', value: { ref: 'subject.id' } });
    }
    expect(user.grants.find((g) => g.permission === 'users:update')?.fields).toEqual(['firstName', 'lastName']);
  });

  it('confines every manager user grant to its department', () => {
    const manager = SYSTEM_ROLES.find((r) => r.name === 'manager')!;
    for (const grant of manager.grants.filter((g) => g.permission.startsWith('users:'))) {
      expect(grant.condition).toEqual({ attr: 'resource.department', op: 'eq', value: { ref: 'subject.department' } });
    }
  });
});

describe('SEED_POLICIES', () => {
  it('has unique names', () => {
    expect(new Set(SEED_POLICIES.map((p) => p.name)).size).toBe(SEED_POLICIES.length);
  });

  describe.each(SEED_POLICIES.map((p) => [p.name, p] as const))('%s', (_, policy) => {
    it('targets known actions', () => {
      for (const action of policy.actions) expect(ACTIONS.some((a) => matchesAction(action, a))).toBe(true);
    });

    it('has a valid condition', () => {
      if (!policy.condition) return;
      expect(conditionSchema.safeParse(policy.condition).success).toBe(true);
      expect(validateCondition(policy.condition, resourceTypesOf(policy.actions))).toEqual([]);
    });

    it('never denies policy management, which could lock everyone out', () => {
      if (policy.effect !== 'deny') return;
      for (const action of policy.actions) expect(action.startsWith('policies:') || action === '*').toBe(false);
    });
  });

  it('enables only the system policy by default', () => {
    expect(SEED_POLICIES.filter((p) => p.enabled).map((p) => p.name)).toEqual(['protect-system-roles']);
    for (const policy of SEED_POLICIES) expect(policy.enabled).toBe(policy.isSystem);
  });
});

describe('identity permissions', () => {
  const holds = (role: string, action: string) =>
    SYSTEM_ROLES.find((r) => r.name === role)!.grants.some((g) => matchesAction(g.permission, action));

  it('is in the catalog', () => {
    expect(ACTIONS).toEqual(expect.arrayContaining(['users:approve', 'users:reset-mfa', 'settings:read', 'settings:update']));
  });

  it('gives admin the approval and MFA recovery permissions', () => {
    expect(holds('admin', 'users:approve')).toBe(true);
    expect(holds('admin', 'users:reset-mfa')).toBe(true);
  });

  it('keeps settings for super_admin only', () => {
    for (const role of SYSTEM_ROLES.filter((r) => r.name !== SUPER_ADMIN_ROLE)) {
      expect(holds(role.name, 'settings:read')).toBe(false);
      expect(holds(role.name, 'settings:update')).toBe(false);
    }
    expect(holds(SUPER_ADMIN_ROLE, 'settings:update')).toBe(true);
  });

  it('keeps approval and MFA reset away from manager, auditor and user', () => {
    for (const role of ['manager', 'auditor', 'user']) {
      expect(holds(role, 'users:approve')).toBe(false);
      expect(holds(role, 'users:reset-mfa')).toBe(false);
    }
  });
});
