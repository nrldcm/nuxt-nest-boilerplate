import type { ResourceType } from './attributes.js';

export const PERMISSIONS = {
  'users:create': 'Create users',
  'users:read': 'View users',
  'users:update': 'Update user profile fields',
  'users:delete': 'Delete users',
  'users:assign-roles': 'Assign roles to users',
  'users:manage-status': 'Activate, suspend or unlock users and end their sessions',
  'users:revoke-sessions': 'End one session of another user',
  'users:reset-password': 'Set a new password for another user',
  'users:approve': 'Approve or reject self sign-ups',
  'users:reset-mfa': 'Review account recovery requests and reset a user\'s MFA',
  'settings:read': 'View organization settings',
  'settings:update': 'Change organization settings',
  'roles:create': 'Create roles',
  'roles:read': 'View roles',
  'roles:update': 'Update roles and their grants',
  'roles:delete': 'Delete roles',
  'permissions:read': 'View the permission catalog',
  'policies:create': 'Create access policies',
  'policies:read': 'View access policies',
  'policies:update': 'Update access policies',
  'policies:delete': 'Delete access policies',
  'policies:simulate': 'Simulate access decisions',
  'audit-trail:read': 'View the audit trail of changes and security events',
  'audit-logs:read': 'View HTTP request audit logs',
  'system:config:read': 'View runtime configuration, its history and the running instances',
  'system:config:write': 'Change, restore, approve or reject runtime configuration',
  'system:restart': 'Restart the API and web servers',
  'system:schedule': 'Schedule, change and cancel planned activities and announcements',
  'sso-clients:read': 'View the apps that sign in through single sign-on',
  'sso-clients:manage': 'Register, change and remove single sign-on apps and rotate their secrets',
} as const;

export type Action = keyof typeof PERMISSIONS;
export const ACTIONS = Object.keys(PERMISSIONS) as Action[];

export const USER_UPDATABLE_FIELDS = ['firstName', 'lastName', 'department', 'email'] as const;
export type UserUpdatableField = (typeof USER_UPDATABLE_FIELDS)[number];

export const FIELD_SCOPED_ACTIONS: Partial<Record<Action, readonly string[]>> = {
  'users:update': USER_UPDATABLE_FIELDS,
};

const WILDCARD_RESOURCES = [...new Set(ACTIONS.map((a) => a.split(':')[0]))];

/** Every grantable permission code: concrete actions plus `*` and `<resource>:*`. */
export const PERMISSION_CODES: readonly string[] = [
  '*',
  ...WILDCARD_RESOURCES.map((r) => `${r}:*`),
  ...ACTIONS,
];

export function describePermission(code: string): string {
  if (code === '*') return 'Every action on every resource, except the system tools';
  if (code.endsWith(':*')) return `Every action on ${code.slice(0, -2)}`;
  return PERMISSIONS[code as Action] ?? code;
}

export function isPermissionCode(code: string): boolean {
  return PERMISSION_CODES.includes(code);
}

export function matchesAction(pattern: string, action: string): boolean {
  if (pattern === '*' || pattern === action) return true;
  return pattern.endsWith(':*') && action.startsWith(pattern.slice(0, -1));
}

/** The system tools: configuration, restarts and planned activities. */
export const isSystemAction = (code: string): boolean => code.startsWith('system:');

/**
 * Whether a permission that was given out allows an action. Unlike `matchesAction`, `*` does not reach the
 * system tools: they need a grant that names them, which only the developer role has. A super admin
 * therefore cannot use them. Deny policies keep using `matchesAction`, so `*` still denies everything.
 */
export function grantsAction(pattern: string, action: string): boolean {
  if (pattern === '*' && isSystemAction(action)) return false;
  return matchesAction(pattern, action);
}

export function actionsMatching(pattern: string): Action[] {
  return ACTIONS.filter((action) => matchesAction(pattern, action));
}

export function resourceTypeOf(action: Action): ResourceType {
  return action.slice(0, action.indexOf(':')) as ResourceType;
}

/** Resource types a set of permission patterns can apply to. */
export function resourceTypesOf(patterns: readonly string[]): ResourceType[] {
  return [...new Set(patterns.flatMap(actionsMatching).map(resourceTypeOf))];
}
