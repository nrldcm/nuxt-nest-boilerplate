import * as z from 'zod'
import { activityOpAccess, activityOpSchemas } from './system-activities'
import type { ActivityOpOutputs } from './system-activities'
import { CONFIG_TARGETS, CONFIG_VERSION_STATUSES, RESTART_MODES } from '../types/system-console'
import type {
  ConfigDiff, ConfigList, ConfigVersion, ConfigVersionPage, ConsoleStatus, InstanceList, RestartResult
} from '../types/system-console'

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, 'must be a UUID').transform(v => v.toLowerCase())
const id = z.strictObject({ id: uuid })
const target = z.enum(CONFIG_TARGETS)

/** Why a change is made: kept in the history and the audit trail. */
export const SYSTEM_REASON_MIN = 3
export const SYSTEM_REASON_MAX = 500
export const SYSTEM_VALUE_MAX = 4096
export const SYSTEM_CHANGES_MAX = 50

const reason = z.string().trim().min(SYSTEM_REASON_MIN, `must be at least ${SYSTEM_REASON_MIN} characters`).max(SYSTEM_REASON_MAX)
const keyName = z.string().trim().min(1).max(100).regex(/^[A-Za-z][A-Za-z0-9_]*$/, 'is not a valid setting name')
// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/
const configValue = z.string().max(SYSTEM_VALUE_MAX).refine(value => !CONTROL_CHARACTERS.test(value), 'must not contain control characters')

export const systemOpSchemas = {
  'system.status': z.strictObject({}),
  'system.config': z.strictObject({ service: target.default('api') }),
  'system.configChange': z.strictObject({
    service: target.default('api'),
    reason,
    /** A null value removes the override, so the environment or the default applies again. */
    changes: z.array(z.strictObject({ key: keyName, value: configValue.nullable() }))
      .min(1)
      .max(SYSTEM_CHANGES_MAX)
      .refine(list => new Set(list.map(change => change.key)).size === list.length, 'each setting may appear once')
  }),
  'system.versions': z.strictObject({
    service: target.default('api'),
    status: z.enum(CONFIG_VERSION_STATUSES).optional(),
    before: z.number().int().min(1).max(2_147_483_647).optional(),
    limit: z.number().int().min(1).max(100).optional()
  }),
  'system.version': id,
  'system.versionDiff': z.strictObject({ id: uuid, against: z.enum(['previous', 'current']).default('previous') }),
  'system.versionRestore': z.strictObject({ id: uuid, reason }),
  'system.versionApprove': id,
  'system.versionReject': z.strictObject({ id: uuid, reason }),
  'system.instances': z.strictObject({ service: target.optional() }),
  'system.restart': z.strictObject({
    service: target,
    mode: z.enum(RESTART_MODES),
    instanceId: uuid.optional(),
    reason
  }).refine(body => (body.mode === 'single') === (body.instanceId !== undefined), {
    message: 'instanceId is required for mode "single" and not allowed otherwise',
    path: ['instanceId']
  }),
  /** Planned activities: restarts, maintenance and notices scheduled ahead. */
  ...activityOpSchemas
} as const

export type SystemOpName = keyof typeof systemOpSchemas

export interface SystemOpOutputs extends ActivityOpOutputs {
  'system.status': ConsoleStatus
  'system.config': ConfigList
  'system.configChange': ConfigVersion
  'system.versions': ConfigVersionPage
  'system.version': ConfigVersion
  'system.versionDiff': ConfigDiff
  'system.versionRestore': ConfigVersion
  'system.versionApprove': ConfigVersion
  'system.versionReject': ConfigVersion
  'system.instances': InstanceList
  'system.restart': RestartResult
}

/** Reading needs either permission; every write is its own permission and is checked again by the API. */
export const systemOpAccess: Record<SystemOpName, string> = {
  'system.status': 'system:config:read|system:restart',
  'system.config': 'system:config:read',
  'system.configChange': 'system:config:write',
  'system.versions': 'system:config:read',
  'system.version': 'system:config:read',
  'system.versionDiff': 'system:config:read',
  'system.versionRestore': 'system:config:write',
  'system.versionApprove': 'system:config:write',
  'system.versionReject': 'system:config:write',
  'system.instances': 'system:config:read|system:restart',
  'system.restart': 'system:restart',
  ...activityOpAccess
}
