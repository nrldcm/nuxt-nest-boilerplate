import { PasswordHasher } from '@nestjs/authentication';
import type { DataSource, EntityManager } from 'typeorm';
import type { Condition } from '../access-control/condition.js';
import { describePermission, PERMISSION_CODES } from '../access-control/permissions.js';
import { SUPER_ADMIN_ROLE } from '../auth/auth-user.js';
import { passwordSchema } from '../common/validation.js';
import { PolicyEntity } from '../policies/entities/policy.entity.js';
import { PermissionEntity } from '../roles/entities/permission.entity.js';
import { RoleGrantEntity } from '../roles/entities/role-grant.entity.js';
import { RoleEntity } from '../roles/entities/role.entity.js';
import { UserEntity } from '../users/entities/user.entity.js';
import { newId } from './columns.js';

interface GrantDefinition {
  permission: string;
  condition?: Condition;
  fields?: string[];
}

interface RoleDefinition {
  name: string;
  description: string;
  level: number;
  grants: GrantDefinition[];
}

interface PolicyDefinition {
  name: string;
  description: string;
  effect: 'allow' | 'deny';
  actions: string[];
  condition: Condition | null;
  enabled: boolean;
  isSystem: boolean;
}

export const DEVELOPER_ROLE = 'developer';

const OWN_RECORD: Condition = { attr: 'resource.id', op: 'eq', value: { ref: 'subject.id' } };
const SAME_DEPARTMENT: Condition = { attr: 'resource.department', op: 'eq', value: { ref: 'subject.department' } };

export const SYSTEM_ROLES: RoleDefinition[] = [
  {
    name: SUPER_ADMIN_ROLE,
    description: 'Everything except the system tools, which only a developer can use. Assignable only through the seed.',
    level: 1000,
    grants: [{ permission: '*' }],
  },
  {
    // Above admin, so an admin cannot reset this account's password or MFA and take over the System console.
    name: DEVELOPER_ROLE,
    description: 'The only role that runs the system tools: configuration, restarts and planned activities. Reads the audit trail and request logs',
    level: 900,
    grants: [
      { permission: 'system:*' },
      { permission: 'audit-trail:read' },
      { permission: 'audit-logs:read' },
    ],
  },
  {
    name: 'admin',
    description: 'Manages users below its level and reads the audit trail and request logs',
    level: 500,
    grants: [
      { permission: 'users:*' },
      { permission: 'audit-trail:read' },
      { permission: 'audit-logs:read' },
    ],
  },
  {
    name: 'auditor',
    description: 'Read-only access to users, the audit trail and request logs',
    level: 300,
    grants: [
      { permission: 'users:read' },
      { permission: 'audit-trail:read' },
      { permission: 'audit-logs:read' },
    ],
  },
  {
    name: 'manager',
    description: 'Manages the users of its own department (ABAC)',
    level: 200,
    grants: [
      { permission: 'users:read', condition: SAME_DEPARTMENT },
      { permission: 'users:create', condition: SAME_DEPARTMENT },
      { permission: 'users:update', condition: SAME_DEPARTMENT, fields: ['firstName', 'lastName'] },
      { permission: 'users:manage-status', condition: SAME_DEPARTMENT },
      { permission: 'users:revoke-sessions', condition: SAME_DEPARTMENT },
      { permission: 'users:assign-roles', condition: SAME_DEPARTMENT },
    ],
  },
  {
    name: 'user',
    description: 'Reads and edits its own profile (ABAC)',
    level: 100,
    grants: [
      { permission: 'users:read', condition: OWN_RECORD },
      { permission: 'users:update', condition: OWN_RECORD, fields: ['firstName', 'lastName'] },
    ],
  },
];

export const SEED_POLICIES: PolicyDefinition[] = [
  {
    name: 'protect-system-roles',
    description: 'Built-in roles cannot be modified or deleted by anyone.',
    effect: 'deny',
    actions: ['roles:update', 'roles:delete'],
    condition: { attr: 'resource.isSystem', op: 'eq', value: true },
    enabled: true,
    isSystem: true,
  },
  {
    name: 'require-mfa-for-sensitive-user-actions',
    description: 'Deletes, password resets and role changes require an MFA-verified session. Enable once admins use MFA.',
    effect: 'deny',
    actions: ['users:delete', 'users:reset-password', 'users:assign-roles'],
    condition: { not: { attr: 'subject.mfa', op: 'eq', value: true } },
    enabled: false,
    isSystem: false,
  },
  {
    name: 'user-admin-from-private-network-only',
    description: 'User management only from private networks.',
    effect: 'deny',
    actions: ['users:create', 'users:delete', 'users:reset-password', 'users:assign-roles', 'users:manage-status'],
    condition: {
      not: {
        attr: 'env.ip',
        op: 'cidr',
        value: ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '127.0.0.0/8', '::1/128', 'fc00::/7'],
      },
    },
    enabled: false,
    isSystem: false,
  },
  {
    name: 'deletes-during-business-hours',
    description: 'User deletion only Monday to Friday, 01:00-10:59 UTC (09:00-18:59 UTC+8).',
    effect: 'deny',
    actions: ['users:delete'],
    condition: {
      any: [
        { attr: 'env.dayOfWeek', op: 'in', value: [0, 6] },
        { attr: 'env.hour', op: 'lt', value: 1 },
        { attr: 'env.hour', op: 'gt', value: 10 },
      ],
    },
    enabled: false,
    isSystem: false,
  },
];

export interface SeedAccount {
  email: string;
  password: string;
  firstName?: string;
  lastName?: string;
}

export interface SeedOptions {
  admin?: SeedAccount;
  developer?: SeedAccount;
  passwordHasher?: PasswordHasher;
  log?: (message: string) => void;
}

async function syncPermissions(manager: EntityManager): Promise<Map<string, string>> {
  const repository = manager.getRepository(PermissionEntity);
  const existing = await repository.find();
  const missing = PERMISSION_CODES.filter((code) => !existing.some((p) => p.code === code));
  if (missing.length > 0) {
    const rows = missing.map((code) => ({ id: newId(), code, description: describePermission(code) }));
    // Copies: on MySQL, TypeORM writes re-read values back onto bulk-inserted objects by position.
    await repository.insert(rows.map((row) => ({ ...row })));
    existing.push(...(rows as PermissionEntity[]));
  }
  return new Map(existing.map((p) => [p.code, p.id]));
}

async function syncRole(manager: EntityManager, definition: RoleDefinition, permissionIds: Map<string, string>) {
  const roles = manager.getRepository(RoleEntity);
  let role = await roles.findOneBy({ name: definition.name });
  if (!role) {
    await roles.insert({ id: newId(), name: definition.name, description: definition.description, level: definition.level, isSystem: true });
    role = await roles.findOneByOrFail({ name: definition.name });
  } else {
    await roles.update({ id: role.id }, { description: definition.description, level: definition.level, isSystem: true });
  }
  const grants = manager.getRepository(RoleGrantEntity);
  await grants.delete({ roleId: role.id });
  await grants.insert(
    definition.grants.map((grant) => ({
      id: newId(),
      roleId: role.id,
      permissionId: permissionIds.get(grant.permission)!,
      condition: grant.condition ?? null,
      fields: grant.fields ?? null,
    })),
  );
  return role;
}

async function syncPolicy(manager: EntityManager, definition: PolicyDefinition) {
  const policies = manager.getRepository(PolicyEntity);
  const existing = await policies.findOneBy({ name: definition.name });
  if (!existing) {
    await policies.insert({
      id: newId(),
      ...definition,
      fields: null,
      createdById: null,
      updatedById: null,
    });
  } else if (definition.isSystem) {
    await policies.update({ id: existing.id }, { ...definition });
  }
}

/** Idempotent: safe to run on every deploy. Built-in roles and policies are reset to their definitions. */
export async function seed(dataSource: DataSource, options: SeedOptions = {}): Promise<void> {
  const log = options.log ?? (() => undefined);
  await dataSource.transaction(async (manager) => {
    const permissionIds = await syncPermissions(manager);
    log(`Permissions: ${permissionIds.size}`);
    for (const role of SYSTEM_ROLES) await syncRole(manager, role, permissionIds);
    log(`Roles: ${SYSTEM_ROLES.map((r) => r.name).join(', ')}`);
    for (const policy of SEED_POLICIES) await syncPolicy(manager, policy);
    log(`Policies: ${SEED_POLICIES.map((p) => p.name).join(', ')}`);
  });

  const hasher = options.passwordHasher ?? new PasswordHasher();
  if (options.admin) {
    const account = { firstName: 'Super', lastName: 'Admin', ...options.admin };
    const { user, role } = await ensureAccount(dataSource, hasher, account, SUPER_ADMIN_ROLE, 'SEED_ADMIN_PASSWORD', log);
    if (!(user.roles ?? []).some((r) => r.id === role.id)) await grantRole(dataSource, user, role, log);
  }
  if (options.developer) {
    const account = { firstName: 'System', lastName: 'Developer', ...options.developer };
    const { user, role, created } = await ensureAccount(dataSource, hasher, account, DEVELOPER_ROLE, 'SEED_DEV_PASSWORD', log);
    // Only for a new account: a later seed must not give back a role that was taken away on purpose.
    if (created) await grantRole(dataSource, user, role, log);
  }
}

async function ensureAccount(
  dataSource: DataSource,
  hasher: PasswordHasher,
  account: SeedAccount,
  roleName: string,
  passwordVariable: string,
  log: (message: string) => void,
): Promise<{ user: UserEntity; role: RoleEntity; created: boolean }> {
  const parsed = passwordSchema.safeParse(account.password);
  if (!parsed.success) throw new Error(`${passwordVariable} ${parsed.error.issues.map((i) => i.message).join('; ')}`);

  const users = dataSource.getRepository(UserEntity);
  const email = account.email.trim().toLowerCase();
  const role = await dataSource.getRepository(RoleEntity).findOneByOrFail({ name: roleName });
  const existing = await users.findOne({ where: { email }, relations: { roles: true } });
  if (existing) return { user: existing, role, created: false };

  const id = newId();
  await users.insert({
    id,
    email,
    passwordHash: await hasher.hash(account.password),
    firstName: account.firstName,
    lastName: account.lastName,
    department: null,
    status: 'active',
    failedLoginCount: 0,
    lockedUntil: null,
    lastLoginAt: null,
    passwordChangedAt: new Date(),
    sessionsValidAfter: null,
    createdById: null,
  });
  log(`Created ${roleName} account ${email}`);
  return { user: await users.findOneOrFail({ where: { id }, relations: { roles: true } }), role, created: true };
}

async function grantRole(dataSource: DataSource, user: UserEntity, role: RoleEntity, log: (message: string) => void): Promise<void> {
  await dataSource.createQueryBuilder().relation(UserEntity, 'roles').of(user.id).add(role.id);
  log(`Granted ${role.name} to ${user.email}`);
}
