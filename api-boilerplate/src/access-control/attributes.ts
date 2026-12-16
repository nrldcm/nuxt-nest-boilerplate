export type AttributeType = 'string' | 'uuid' | 'number' | 'boolean' | 'string[]' | 'ip';

/** How the web rule builder asks for a value that the type alone does not say. */
export const ATTRIBUTE_INPUTS = ['hour', 'weekday', 'role'] as const;

export interface AttributeDefinition {
  readonly type: AttributeType;
  readonly enum?: readonly string[];
  readonly column?: string;
  readonly description: string;
  /** Short name for people who are not developers, shown by the rule builder. Without it, the name is split into words. */
  readonly label?: string;
  readonly input?: (typeof ATTRIBUTE_INPUTS)[number];
  /** Works in conditions, but the rule builder does not offer it: only for people who write the condition by hand. */
  readonly advanced?: boolean;
}

export const USER_STATUSES = ['active', 'suspended', 'pending'] as const;
export type UserStatus = (typeof USER_STATUSES)[number];

export const POLICY_EFFECTS = ['allow', 'deny'] as const;
export type PolicyEffect = (typeof POLICY_EFFECTS)[number];

export const HTTP_METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'] as const;

export const SUBJECT_ATTRIBUTES = {
  id: { type: 'uuid', label: 'Account', description: 'Id of the signed-in user' },
  email: { type: 'string', label: 'Email', description: 'Email of the signed-in user' },
  department: { type: 'string', label: 'Department', description: 'Department of the signed-in user (may be null)' },
  status: { type: 'string', enum: USER_STATUSES, label: 'Account status', description: 'Account status' },
  roles: { type: 'string[]', input: 'role', label: 'Roles', description: 'Role names held by the signed-in user' },
  level: { type: 'number', label: 'Role level', description: 'Highest role level of the signed-in user' },
  mfa: { type: 'boolean', label: 'Has used two-step verification', description: 'Whether the access token was issued after a verified second factor' },
} as const satisfies Record<string, AttributeDefinition>;

export const ENVIRONMENT_ATTRIBUTES = {
  ip: { type: 'ip', label: 'Network address', description: 'Client IP address' },
  localDay: { type: 'number', input: 'weekday', label: 'Day of the week', description: 'Day of the week in the time zone of the organization, SCHEDULE_DEFAULT_TIMEZONE (0 = Sunday)' },
  localHour: { type: 'number', input: 'hour', label: 'Time of day', description: 'Hour of the day in the time zone of the organization, SCHEDULE_DEFAULT_TIMEZONE (0-23)' },
  hour: { type: 'number', input: 'hour', advanced: true, label: 'Time of day (UTC)', description: 'Hour of day in UTC (0-23)' },
  dayOfWeek: { type: 'number', input: 'weekday', advanced: true, label: 'Day of the week (UTC)', description: 'Day of week in UTC (0 = Sunday)' },
} as const satisfies Record<string, AttributeDefinition>;

export const RESOURCE_ATTRIBUTES = {
  users: {
    id: { type: 'uuid', column: 'id', label: 'Account', description: 'User id' },
    email: { type: 'string', column: 'email', label: 'Email', description: 'User email' },
    department: { type: 'string', column: 'department', label: 'Department', description: 'User department' },
    status: { type: 'string', enum: USER_STATUSES, column: 'status', label: 'Account status', description: 'User status' },
    createdById: { type: 'uuid', column: 'created_by_id', label: 'Created by', description: 'Id of the user who created this user' },
  },
  roles: {
    id: { type: 'uuid', column: 'id', label: 'Role ID', description: 'Role id' },
    name: { type: 'string', input: 'role', column: 'name', label: 'Role name', description: 'Role name' },
    level: { type: 'number', column: 'level', label: 'Role level', description: 'Role level' },
    isSystem: { type: 'boolean', column: 'is_system', label: 'Is built in', description: 'Built-in role' },
  },
  permissions: {
    code: { type: 'string', column: 'code', label: 'Permission code', description: 'Permission code' },
  },
  policies: {
    id: { type: 'uuid', column: 'id', label: 'Policy ID', description: 'Policy id' },
    name: { type: 'string', column: 'name', label: 'Policy name', description: 'Policy name' },
    effect: { type: 'string', enum: POLICY_EFFECTS, column: 'effect', label: 'Effect', description: 'allow or deny' },
    isSystem: { type: 'boolean', column: 'is_system', label: 'Is built in', description: 'Built-in policy' },
  },
  'audit-trail': {
    actorId: { type: 'uuid', column: 'actor_id', label: 'Done by', description: 'Id of the acting user' },
    action: { type: 'string', column: 'action', label: 'Action', description: 'Audited action' },
    resourceType: { type: 'string', column: 'resource_type', label: 'Kind of record', description: 'Audited resource type' },
  },
  'audit-logs': {
    userId: { type: 'uuid', column: 'user_id', label: 'Sent by', description: 'Id of the user who sent the request' },
    method: { type: 'string', enum: HTTP_METHODS, column: 'method', label: 'Request method', description: 'HTTP method' },
    statusCode: { type: 'number', column: 'status_code', label: 'Answer code', description: 'HTTP status code' },
  },
  settings: {
    key: { type: 'string', column: 'key', label: 'Setting name', description: 'Setting key' },
  },
  system: {
    service: { type: 'string', enum: ['api', 'web'], column: 'service', label: 'Server', description: 'Service a configuration change or restart targets' },
  },
  'sso-clients': {
    id: { type: 'uuid', column: 'id', label: 'App ID', description: 'SSO client id' },
    type: { type: 'string', enum: ['confidential', 'public'], column: 'type', label: 'Kind of app', description: 'confidential (has a secret) or public' },
    enabled: { type: 'boolean', column: 'enabled', label: 'Is turned on', description: 'Whether the app may sign users in' },
  },
} as const satisfies Record<string, Record<string, AttributeDefinition>>;

export type ResourceType = keyof typeof RESOURCE_ATTRIBUTES;
export const RESOURCE_TYPES = Object.keys(RESOURCE_ATTRIBUTES) as ResourceType[];

/** Names people see for a resource, where its code split into words does not say enough. A new resource works without one. */
export const RESOURCE_LABELS: Partial<Record<ResourceType, string>> = {
  users: 'People',
  policies: 'Access policies',
  'audit-logs': 'Request logs',
  system: 'System tools',
  'sso-clients': 'Single sign-on apps',
};

export interface SubjectAttributes {
  id: string;
  email: string;
  department: string | null;
  status: UserStatus;
  roles: string[];
  level: number;
  mfa: boolean;
}

export interface EnvironmentAttributes {
  ip: string;
  /** UTC. */
  hour: number;
  /** UTC, 0 = Sunday. */
  dayOfWeek: number;
  /** In the time zone of the organization. */
  localHour: number;
  /** In the time zone of the organization, 0 = Sunday. */
  localDay: number;
}

function own(record: object, name: string): AttributeDefinition | undefined {
  return Object.prototype.hasOwnProperty.call(record, name)
    ? (record as Record<string, AttributeDefinition>)[name]
    : undefined;
}

export function resourceAttribute(type: ResourceType, name: string): AttributeDefinition | undefined {
  return own(RESOURCE_ATTRIBUTES[type], name);
}

/**
 * Resolves `subject.x`, `env.x` or `resource.x`. A resource attribute must exist with
 * the same type on every resource type the condition can apply to.
 */
export function lookupAttribute(
  path: string,
  resourceTypes: readonly ResourceType[],
): AttributeDefinition | undefined {
  const dot = path.indexOf('.');
  if (dot <= 0) return undefined;
  const scope = path.slice(0, dot);
  const name = path.slice(dot + 1);
  if (scope === 'subject') return own(SUBJECT_ATTRIBUTES, name);
  if (scope === 'env') return own(ENVIRONMENT_ATTRIBUTES, name);
  if (scope !== 'resource' || resourceTypes.length === 0) return undefined;
  const definitions = resourceTypes.map((type) => resourceAttribute(type, name));
  const first = definitions[0];
  if (!first || definitions.some((d) => !d || d.type !== first.type)) return undefined;
  return first;
}
