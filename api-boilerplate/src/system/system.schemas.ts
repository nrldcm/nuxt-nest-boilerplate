import { z } from 'zod';
import { uuidSchema } from '../common/http/pagination.js';
import { CONFIG_GROUPS, CONFIG_TYPES } from './config-registry.js';
import { CONFIG_TARGETS, CONFIG_VERSION_STATUSES } from './entities/config-version.entity.js';
import { INSTANCE_STATUSES, RESTART_MODES } from './entities/service-instance.entity.js';

export const targetSchema = z.enum(CONFIG_TARGETS);
const reason = z.string().trim().min(3).max(500).describe('Why the change is made; kept in the history and the audit trail');

export const secretHintSchema = z.object({
  fingerprint: z.string().describe('First 8 hex characters of an HMAC of the value'),
  last4: z.string().nullable().describe('Last 4 characters, only for values of 16 characters or more'),
});

export const configItemSchema = z
  .object({
    key: z.string(),
    service: targetSchema,
    group: z.enum(CONFIG_GROUPS),
    type: z.enum(CONFIG_TYPES),
    reload: z.enum(['hot', 'restart']),
    description: z.string(),
    bootstrap: z.boolean().describe('Read from the real environment; it cannot be changed here'),
    values: z.array(z.string()).nullable().describe('Allowed values of an enum key'),
    source: z.enum(['env', 'override', 'default']),
    value: z.string().nullable().describe('Always null for a secret'),
    isSet: z.boolean(),
    hint: secretHintSchema.nullable().describe('Fingerprint of a secret; never the value'),
    overrideVersion: z.number().int().nullable(),
    restartRequired: z.boolean().describe('A saved change waits for a restart of at least one instance'),
  })
  .meta({ id: 'ConfigItem' });

export const configSchema = z.object({ service: targetSchema, version: z.number().int().describe('Latest applied version, 0 when none'), items: z.array(configItemSchema) }).meta({ id: 'ConfigListResponse' });

export const changeConfigSchema = z
  .strictObject({
    service: targetSchema.default('api'),
    reason,
    changes: z
      .array(z.strictObject({ key: z.string().trim().min(1).max(100), value: z.string().max(4096).nullable().describe('The new value, or null to remove the override and fall back to the environment') }))
      .min(1)
      .max(50)
      .refine((list) => new Set(list.map((change) => change.key)).size === list.length, 'each key may appear once'),
  })
  .meta({ id: 'ChangeConfigRequest' });
export type ChangeConfigInput = z.infer<typeof changeConfigSchema>;

export const reasonSchema = z.strictObject({ reason }).meta({ id: 'ConfigReasonRequest' });
export type ReasonInput = z.infer<typeof reasonSchema>;

export const configChangeSchema = z
  .object({
    key: z.string(),
    secret: z.boolean(),
    from: z.string().nullable().describe('For a secret, a fingerprint'),
    to: z.string().nullable().describe('For a secret, a fingerprint'),
  })
  .meta({ id: 'ConfigChange' });

const personSchema = z.object({ id: z.string(), name: z.string() }).nullable();

export const configVersionSchema = z
  .object({
    id: z.string(),
    version: z.number().int(),
    service: targetSchema,
    status: z.enum(CONFIG_VERSION_STATUSES),
    reason: z.string(),
    changes: z.array(configChangeSchema),
    createdBy: personSchema,
    approvedBy: personSchema,
    createdAt: z.iso.datetime(),
    appliedAt: z.iso.datetime().nullable(),
    restoredFromVersion: z.number().int().nullable(),
  })
  .meta({ id: 'ConfigVersion' });
export type ConfigVersionDto = z.infer<typeof configVersionSchema>;

export const versionsQuerySchema = z.strictObject({
  service: targetSchema.default('api'),
  status: z.enum(CONFIG_VERSION_STATUSES).optional(),
  before: z.coerce.number().int().min(1).optional().describe('Only versions older than this number'),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
export type VersionsQuery = z.infer<typeof versionsQuerySchema>;

export const versionPageSchema = z.object({ items: z.array(configVersionSchema), nextBefore: z.number().int().nullable() }).meta({ id: 'ConfigVersionPage' });

export const configQuerySchema = z.strictObject({ service: targetSchema.default('api') });
export const diffQuerySchema = z.strictObject({ against: z.enum(['previous', 'current']).default('previous') });

export const configDiffSchema = z
  .object({ id: z.string(), version: z.number().int(), service: targetSchema, against: z.enum(['previous', 'current']), changes: z.array(configChangeSchema) })
  .meta({ id: 'ConfigDiff' });

export const consoleStatusSchema = z
  .object({
    approvals: z.number().int().describe('1, or 2 when four-eyes approval is on'),
    ipRestricted: z.boolean(),
    safeMode: z.object({ active: z.boolean(), reason: z.enum(['requested', 'invalid', 'unreadable']).nullable(), keys: z.array(z.string()) }),
    versions: z.object({ api: z.number().int(), web: z.number().int() }),
    pending: z.array(z.object({ id: z.string(), service: targetSchema, version: z.number().int() })),
    restart: z.object({ available: z.boolean(), reason: z.string().nullable() }),
  })
  .meta({ id: 'ConsoleStatus' });

export const instanceSchema = z
  .object({
    id: z.string(),
    service: targetSchema,
    hostname: z.string(),
    pid: z.number().int(),
    version: z.string(),
    configVersion: z.number().int(),
    status: z.enum(INSTANCE_STATUSES),
    startedAt: z.iso.datetime(),
    lastSeenAt: z.iso.datetime(),
    uptimeSeconds: z.number().int(),
    memoryMb: z.number().int().nullable(),
    restartRequestedAt: z.iso.datetime().nullable(),
    restartMode: z.enum(RESTART_MODES).nullable(),
    current: z.boolean().describe('The instance that answered this request'),
  })
  .meta({ id: 'ServiceInstance' });

export const instancesQuerySchema = z.strictObject({ service: targetSchema.optional() });

export const instanceListSchema = z
  .object({ restart: z.object({ available: z.boolean(), reason: z.string().nullable() }), items: z.array(instanceSchema) })
  .meta({ id: 'InstanceList' });

export const restartSchema = z
  .strictObject({
    service: targetSchema,
    mode: z.enum(RESTART_MODES),
    instanceId: uuidSchema.optional().describe('Required for mode "single"'),
    reason,
  })
  .refine((body) => (body.mode === 'single') === (body.instanceId !== undefined), { message: 'instanceId is required for mode "single" and not allowed otherwise', path: ['instanceId'] })
  .meta({ id: 'RestartRequest' });
export type RestartInput = z.infer<typeof restartSchema>;

export const restartResultSchema = z
  .object({ requestId: z.string(), service: targetSchema, mode: z.enum(RESTART_MODES), instances: z.number().int(), requestedAt: z.iso.datetime() })
  .meta({ id: 'RestartResult' });
