import { RESOURCE_TYPES } from './attributes.js';
import {
  ACTIONS,
  actionsMatching,
  describePermission,
  grantsAction,
  FIELD_SCOPED_ACTIONS,
  isPermissionCode,
  matchesAction,
  PERMISSION_CODES,
  resourceTypeOf,
  resourceTypesOf,
  USER_UPDATABLE_FIELDS,
} from './permissions.js';

describe('permission catalog', () => {
  it('contains every action, every resource wildcard and the global wildcard, without duplicates', () => {
    expect(PERMISSION_CODES).toContain('*');
    for (const action of ACTIONS) expect(PERMISSION_CODES).toContain(action);
    for (const type of RESOURCE_TYPES) expect(PERMISSION_CODES).toContain(`${type}:*`);
    expect(new Set(PERMISSION_CODES).size).toBe(PERMISSION_CODES.length);
  });

  it('includes the audit permissions', () => {
    expect(ACTIONS).toEqual(expect.arrayContaining(['audit-trail:read', 'audit-logs:read']));
  });

  it('has a resource attribute registry entry for every resource an action targets', () => {
    expect([...new Set(ACTIONS.map(resourceTypeOf))].sort()).toEqual([...RESOURCE_TYPES].sort());
  });

  it('scopes users:update to the updatable user fields', () => {
    expect(FIELD_SCOPED_ACTIONS['users:update']).toEqual(USER_UPDATABLE_FIELDS);
  });
});

describe('describePermission', () => {
  it('describes wildcards and concrete actions', () => {
    expect(describePermission('*')).toBe('Every action on every resource, except the system tools');
    expect(describePermission('users:*')).toBe('Every action on users');
    expect(describePermission('users:read')).toBe('View users');
  });

  it('falls back to the code for unknown permissions', () => {
    expect(describePermission('unknown:thing')).toBe('unknown:thing');
  });
});

describe('isPermissionCode', () => {
  it.each(['*', 'users:*', 'users:read', 'audit-logs:read', 'audit-trail:*'])('accepts %s', (code) => {
    expect(isPermissionCode(code)).toBe(true);
  });

  it.each(['', 'users', 'users:fly', 'nope:*', 'USERS:READ', '**', 'users:read '])('rejects %j', (code) => {
    expect(isPermissionCode(code)).toBe(false);
  });
});

describe('matchesAction', () => {
  it('matches the global wildcard against everything', () => {
    for (const action of ACTIONS) expect(matchesAction('*', action)).toBe(true);
  });

  it('matches resource wildcards only within the resource', () => {
    expect(matchesAction('users:*', 'users:read')).toBe(true);
    expect(matchesAction('users:*', 'roles:read')).toBe(false);
    expect(matchesAction('users:*', 'usersx:read')).toBe(false);
    expect(matchesAction('audit-trail:*', 'audit-logs:read')).toBe(false);
  });

  it('matches exact codes only', () => {
    expect(matchesAction('users:read', 'users:read')).toBe(true);
    expect(matchesAction('users:read', 'users:update')).toBe(false);
  });
});

describe('grantsAction', () => {
  const system = ACTIONS.filter((action) => action.startsWith('system:'));

  it('does not open the system tools with "*"', () => {
    expect(system.length).toBeGreaterThan(0);
    for (const action of ACTIONS) expect(grantsAction('*', action), action).toBe(!system.includes(action));
  });

  it('opens them when they are named', () => {
    for (const action of system) {
      expect(grantsAction('system:*', action)).toBe(true);
      expect(grantsAction(action, action)).toBe(true);
    }
    expect(grantsAction('users:*', 'system:restart')).toBe(false);
  });
});

describe('actionsMatching', () => {
  it('expands wildcards to concrete actions', () => {
    expect(actionsMatching('roles:*').sort()).toEqual(['roles:create', 'roles:delete', 'roles:read', 'roles:update']);
    expect(actionsMatching('*')).toEqual(ACTIONS);
    expect(actionsMatching('users:read')).toEqual(['users:read']);
    expect(actionsMatching('users:fly')).toEqual([]);
  });
});

describe('resourceTypeOf / resourceTypesOf', () => {
  it('extracts the resource type', () => {
    expect(resourceTypeOf('users:assign-roles')).toBe('users');
    expect(resourceTypeOf('audit-trail:read')).toBe('audit-trail');
  });

  it('deduplicates the resource types of patterns', () => {
    expect(resourceTypesOf(['users:read', 'users:*'])).toEqual(['users']);
    expect(resourceTypesOf(['users:read', 'roles:read']).sort()).toEqual(['roles', 'users']);
    expect(resourceTypesOf(['*']).sort()).toEqual([...RESOURCE_TYPES].sort());
    expect(resourceTypesOf(['bogus:*'])).toEqual([]);
  });
});
