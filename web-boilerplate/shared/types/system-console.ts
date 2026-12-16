/**
 * Hand-written types of the API's System console (`/api/v1/system/*`).
 *
 * `shared/api/schema.d.ts` has not been regenerated for these endpoints yet. They mirror
 * `api-boilerplate/src/system/system.schemas.ts`. Replace them with the generated types
 * (`components['schemas']['ConfigItem']` and so on) once the API document has them.
 */

export const CONFIG_TARGETS = ['api', 'web'] as const
export type ConfigTarget = (typeof CONFIG_TARGETS)[number]

export const CONFIG_TYPES = ['string', 'int', 'bool', 'enum', 'url', 'list', 'secret'] as const
export type ConfigType = (typeof CONFIG_TYPES)[number]

export const CONFIG_VERSION_STATUSES = ['pending', 'applied', 'rejected', 'superseded'] as const
export type ConfigVersionStatus = (typeof CONFIG_VERSION_STATUSES)[number]

export const INSTANCE_STATUSES = ['online', 'draining', 'restarting', 'offline'] as const
export type InstanceStatus = (typeof INSTANCE_STATUSES)[number]

export const RESTART_MODES = ['single', 'rolling', 'all'] as const
export type RestartMode = (typeof RESTART_MODES)[number]

export type ConfigSource = 'env' | 'override' | 'default'
export type ReloadMode = 'hot' | 'restart'

/**
 * One configuration key. The API also sends a fingerprint and the last 4 characters of a secret
 * (`hint`); the web server drops them before they reach the browser, so they are not typed here.
 */
export interface ConfigItem {
  key: string
  service: ConfigTarget
  group: string
  type: ConfigType
  reload: ReloadMode
  description: string
  /** Read from the real environment; it cannot be changed here. */
  bootstrap: boolean
  /** Allowed values of an `enum` key. */
  values: string[] | null
  source: ConfigSource
  /** Always null for a secret. */
  value: string | null
  isSet: boolean
  overrideVersion: number | null
  /** A saved change waits for a restart of at least one instance. */
  restartRequired: boolean
}

export interface ConfigList {
  service: ConfigTarget
  /** Latest applied version, 0 when none. */
  version: number
  items: ConfigItem[]
}

export interface ConfigChange {
  key: string
  secret: boolean
  /** For a secret the API sends a fingerprint; the web server replaces it with null. */
  from: string | null
  to: string | null
}

export interface ConfigPerson {
  id: string
  name: string
}

export interface ConfigVersion {
  id: string
  version: number
  service: ConfigTarget
  status: ConfigVersionStatus
  reason: string
  changes: ConfigChange[]
  createdBy: ConfigPerson | null
  approvedBy: ConfigPerson | null
  createdAt: string
  appliedAt: string | null
  restoredFromVersion: number | null
}

export interface ConfigVersionPage {
  items: ConfigVersion[]
  nextBefore: number | null
}

export interface ConfigDiff {
  id: string
  version: number
  service: ConfigTarget
  against: 'previous' | 'current'
  changes: ConfigChange[]
}

export interface ConsoleStatus {
  /** 1, or 2 when four-eyes approval is on. */
  approvals: number
  ipRestricted: boolean
  safeMode: { active: boolean, reason: 'requested' | 'invalid' | 'unreadable' | null, keys: string[] }
  versions: { api: number, web: number }
  pending: { id: string, service: ConfigTarget, version: number }[]
  restart: RestartAvailability
}

export interface RestartAvailability {
  available: boolean
  reason: string | null
}

export interface ServiceInstance {
  id: string
  service: ConfigTarget
  hostname: string
  pid: number
  version: string
  configVersion: number
  status: InstanceStatus
  startedAt: string
  lastSeenAt: string
  uptimeSeconds: number
  memoryMb: number | null
  restartRequestedAt: string | null
  restartMode: RestartMode | null
  /** The instance that answered this request. */
  current: boolean
}

export interface InstanceList {
  restart: RestartAvailability
  items: ServiceInstance[]
}

export interface RestartResult {
  requestId: string
  service: ConfigTarget
  mode: RestartMode
  instances: number
  requestedAt: string
}

/** One problem the API found in a change: `key` is the configuration key. */
export interface ConfigViolation {
  key: string
  message: string
}
