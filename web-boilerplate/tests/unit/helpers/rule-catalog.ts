import type { AttributeCatalog, Permission } from '../../../shared/types/api'

/** The answer of `GET /policies/attributes`, shortened to what the tests need. */
export const CATALOG: AttributeCatalog = {
  operators: ['eq', 'ne', 'in', 'nin', 'gt', 'gte', 'lt', 'lte', 'contains', 'exists', 'cidr'],
  subject: [
    { name: 'id', type: 'uuid', label: 'Account', description: 'Id of the signed-in user' },
    { name: 'email', type: 'string', label: 'Email', description: 'Email' },
    { name: 'department', type: 'string', label: 'Department', description: 'Department' },
    { name: 'status', type: 'string', enum: ['active', 'suspended', 'pending'], label: 'Account status', description: 'Account status' },
    { name: 'roles', type: 'string[]', input: 'role', label: 'Roles', description: 'Role names' },
    { name: 'level', type: 'number', label: 'Role level', description: 'Highest role level' },
    { name: 'mfa', type: 'boolean', label: 'Has used two-step verification', description: 'Second factor' }
  ],
  environment: [
    { name: 'ip', type: 'ip', label: 'Network address', description: 'Client IP address' },
    { name: 'localDay', type: 'number', input: 'weekday', label: 'Day of the week', description: 'Local day' },
    { name: 'localHour', type: 'number', input: 'hour', label: 'Time of day', description: 'Local hour' },
    { name: 'hour', type: 'number', input: 'hour', advanced: true, label: 'Time of day (UTC)', description: 'UTC hour' },
    { name: 'dayOfWeek', type: 'number', input: 'weekday', advanced: true, label: 'Day of the week (UTC)', description: 'UTC day' }
  ],
  resources: {
    users: [
      { name: 'id', type: 'uuid', label: 'Account', description: 'User id' },
      { name: 'email', type: 'string', label: 'Email', description: 'User email' },
      { name: 'department', type: 'string', label: 'Department', description: 'User department' },
      { name: 'status', type: 'string', enum: ['active', 'suspended', 'pending'], label: 'Account status', description: 'User status' },
      { name: 'createdById', type: 'uuid', label: 'Created by', description: 'Creator' }
    ],
    roles: [
      { name: 'id', type: 'uuid', label: 'Role ID', description: 'Role id' },
      { name: 'name', type: 'string', input: 'role', label: 'Role name', description: 'Role name' },
      { name: 'level', type: 'number', label: 'Role level', description: 'Role level' },
      { name: 'isSystem', type: 'boolean', label: 'Is built in', description: 'Built-in role' }
    ],
    policies: [{ name: 'isSystem', type: 'boolean', label: 'Is built in', description: 'Built-in policy' }],
    system: [{ name: 'service', type: 'string', enum: ['api', 'web'], label: 'Server', description: 'Service' }]
  },
  resourceLabels: { users: 'People', policies: 'Access policies', system: 'System tools' },
  fieldScopedActions: { 'users:update': ['firstName', 'lastName', 'department', 'email'] },
  timeZone: 'Asia/Manila'
}

export const PERMISSIONS: Permission[] = [
  { code: '*', description: 'Every action on every resource, except the system tools' },
  { code: 'users:*', description: 'Every action on users' },
  { code: 'roles:*', description: 'Every action on roles' },
  { code: 'policies:*', description: 'Every action on policies' },
  { code: 'system:*', description: 'Every action on system' },
  { code: 'users:read', description: 'View users' },
  { code: 'users:update', description: 'Update user profile fields' },
  { code: 'users:delete', description: 'Delete users' },
  { code: 'roles:read', description: 'View roles' },
  { code: 'policies:update', description: 'Update access policies' },
  { code: 'system:restart', description: 'Restart the API and web servers' }
]

/** What a developer adds in the API: a resource, its details without a label, and a permission. The web has no word of it. */
export const WITH_INVOICES: { catalog: AttributeCatalog, permissions: Permission[] } = {
  catalog: {
    ...CATALOG,
    resources: {
      ...CATALOG.resources,
      'sales-invoices': [
        { name: 'totalAmount', type: 'number', description: 'Total' },
        { name: 'paymentState', type: 'string', enum: ['unpaid', 'paid'], description: 'State' },
        { name: 'isOverdue', type: 'boolean', description: 'Overdue' },
        { name: 'ownerId', type: 'uuid', description: 'Owner' }
      ]
    },
    fieldScopedActions: { ...CATALOG.fieldScopedActions, 'sales-invoices:update': ['dueDate'] }
  },
  permissions: [...PERMISSIONS, { code: 'sales-invoices:*', description: 'Every action on sales-invoices' }, { code: 'sales-invoices:update', description: 'Change an invoice' }]
}

const OWN_RECORD = { attr: 'resource.id', op: 'eq', value: { ref: 'subject.id' } }
const SAME_DEPARTMENT = { attr: 'resource.department', op: 'eq', value: { ref: 'subject.department' } }

/** Every condition of the API's seed (`database/seed.ts`), with the actions it belongs to and how it reads. */
export const SEED_RULES = [
  { actions: ['users:read'], condition: OWN_RECORD, words: 'when the record’s account is the same as the person’s own account' },
  { actions: ['users:update'], condition: SAME_DEPARTMENT, words: 'when the record’s department is the same as the person’s own department' },
  { actions: ['roles:update', 'roles:delete'], condition: { attr: 'resource.isSystem', op: 'eq', value: true }, words: 'when the record is built in' },
  { actions: ['users:delete'], condition: { not: { attr: 'subject.mfa', op: 'eq', value: true } }, words: 'unless the person has used two-step verification' },
  {
    actions: ['users:create', 'users:delete'],
    condition: { not: { attr: 'env.ip', op: 'cidr', value: ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '127.0.0.0/8', '::1/128', 'fc00::/7'] } },
    words: 'unless the network address is in the range “10.0.0.0/8”, “172.16.0.0/12”, “192.168.0.0/16”, “127.0.0.0/8”, “::1/128” or “fc00::/7”'
  },
  {
    actions: ['users:delete'],
    condition: { any: [{ attr: 'env.dayOfWeek', op: 'in', value: [0, 6] }, { attr: 'env.hour', op: 'lt', value: 1 }, { attr: 'env.hour', op: 'gt', value: 10 }] },
    words: 'when the day of the week (UTC) is Saturday or Sunday, the time of day (UTC) is before 01:00 or the time of day (UTC) is 11:00 or later'
  }
]
