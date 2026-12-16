import { BadRequestException, ForbiddenException } from '@nestjs/common';
import type { AuthUser, Grant } from '../auth/auth-user.js';
import { assertCanDelegate, covers, fieldsAllowedFor, validateFields, validateRule } from './delegation.js';
import { USER_UPDATABLE_FIELDS } from './permissions.js';

function actor(grants: Partial<Grant>[], isSuperAdmin = false): AuthUser {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    email: 'admin@example.com',
    firstName: 'Ada',
    lastName: 'Admin',
    department: null,
    status: 'active',
    roles: [{ id: 'r1', name: isSuperAdmin ? 'super_admin' : 'admin', level: 500 }],
    level: 500,
    isSuperAdmin,
    grants: grants.map((g) => ({ permission: '*', condition: null, fields: null, role: 'admin', ...g })),
    mfa: false,
  };
}

function badRequestMessage(fn: () => void): unknown {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(BadRequestException);
    return ((error as BadRequestException).getResponse() as { message: unknown }).message;
  }
  throw new Error('expected a BadRequestException');
}

describe('covers', () => {
  it.each([
    ['*', '*', true],
    ['*', 'users:read', true],
    ['*', 'users:*', true],
    ['users:*', 'users:read', true],
    ['users:*', 'users:*', true],
    ['users:*', '*', false],
    ['users:*', 'roles:read', false],
    ['users:*', 'usersx:read', false],
    ['users:read', 'users:read', true],
    ['users:read', 'users:*', false],
    ['users:read', 'users:update', false],
    ['users:read', '*', false],
  ])('covers(%s, %s) = %s', (held, wanted, expected) => {
    expect(covers(held, wanted)).toBe(expected);
  });
});

describe('fieldsAllowedFor', () => {
  it('returns the updatable user fields for patterns that include users:update', () => {
    for (const patterns of [['users:update'], ['users:*'], ['*']]) {
      expect([...fieldsAllowedFor(patterns)].sort()).toEqual([...USER_UPDATABLE_FIELDS].sort());
    }
  });

  it('returns nothing for actions without field scoping', () => {
    expect(fieldsAllowedFor(['users:read', 'roles:*']).size).toBe(0);
    expect(fieldsAllowedFor([]).size).toBe(0);
  });
});

describe('validateFields', () => {
  it('accepts known fields', () => {
    expect(() => validateFields(['users:update'], ['firstName', 'lastName'], 'grant')).not.toThrow();
  });

  it('rejects fields on actions that are not field-scoped', () => {
    expect(badRequestMessage(() => validateFields(['roles:update'], ['name'], 'grants[0]'))).toBe(
      'grants[0]: roles:update has no field-scoped actions',
    );
  });

  it('rejects unknown fields', () => {
    expect(badRequestMessage(() => validateFields(['users:update'], ['firstName', 'passwordHash', 'roles'], 'grant'))).toBe(
      'grant: unknown fields passwordHash, roles',
    );
  });
});

describe('validateRule', () => {
  it('accepts a valid conditional, field-scoped rule', () => {
    expect(() =>
      validateRule(
        {
          permission: 'users:update',
          condition: { attr: 'resource.department', op: 'eq', value: { ref: 'subject.department' } },
          fields: ['firstName'],
        },
        'grants[0]',
      ),
    ).not.toThrow();
  });

  it('accepts a rule without condition or fields', () => {
    expect(() => validateRule({ permission: 'roles:read' }, 'grants[0]')).not.toThrow();
    expect(() => validateRule({ permission: 'roles:read', condition: null, fields: null }, 'grants[0]')).not.toThrow();
  });

  it('validates the condition against the permission resource types', () => {
    expect(
      badRequestMessage(() =>
        validateRule({ permission: 'roles:read', condition: { attr: 'resource.department', op: 'exists' } }, 'grants[1]'),
      ),
    ).toEqual(['grants[1]: condition: unknown attribute "resource.department" for roles']);
  });

  it('validates fields', () => {
    expect(() => validateRule({ permission: 'users:read', fields: ['firstName'] }, 'grants[0]')).toThrow(BadRequestException);
  });
});

describe('assertCanDelegate', () => {
  it('lets super admins delegate anything except the system tools', () => {
    const superAdmin = actor([{ permission: '*' }], true);
    expect(() => assertCanDelegate(superAdmin, ['*', 'policies:*'])).not.toThrow();
    for (const permission of ['system:*', 'system:restart', 'system:config:write', 'system:schedule']) {
      expect(() => assertCanDelegate(superAdmin, ['users:read', permission])).toThrow(`You cannot delegate permissions you do not fully hold: ${permission}`);
    }
    expect(() => assertCanDelegate(actor([{ permission: '*' }, { permission: 'system:*' }], true), ['system:restart'])).not.toThrow();
  });

  it('does not let "*" stand for the system tools', () => {
    expect(covers('*', 'system:*')).toBe(false);
    expect(covers('*', 'system:restart')).toBe(false);
    expect(covers('*', '*')).toBe(true);
    expect(covers('system:*', 'system:restart')).toBe(true);
  });

  it('allows permissions covered by an unconditional grant', () => {
    const admin = actor([{ permission: 'users:*' }, { permission: 'roles:read' }]);
    expect(() => assertCanDelegate(admin, ['users:read', 'users:*', 'roles:read'])).not.toThrow();
    expect(() => assertCanDelegate(admin, [])).not.toThrow();
  });

  it('refuses permissions held only with a condition', () => {
    const manager = actor([{ permission: 'users:read', condition: { attr: 'resource.department', op: 'eq', value: 'sales' } }]);
    expect(() => assertCanDelegate(manager, ['users:read'])).toThrow(ForbiddenException);
  });

  it('refuses permissions held only for some fields', () => {
    const editor = actor([{ permission: 'users:update', fields: ['firstName'] }]);
    expect(() => assertCanDelegate(editor, ['users:update'])).toThrow(ForbiddenException);
  });

  it('refuses wider patterns than held and names what is missing', () => {
    const admin = actor([{ permission: 'users:read' }]);
    expect(() => assertCanDelegate(admin, ['users:read', 'users:*', '*'])).toThrow(
      'You cannot delegate permissions you do not fully hold: users:*, *',
    );
  });

  it('allows "*" when it is held unconditionally', () => {
    expect(() => assertCanDelegate(actor([{ permission: '*' }]), ['*'])).not.toThrow();
  });
});
