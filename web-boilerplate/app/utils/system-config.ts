import { isPresentable } from './rpc-error'
import type { ConfigChange, ConfigItem, ConfigSource, ConfigVersionStatus } from '#shared/types/system-console'

/**
 * Logic of the System console's configuration page: validation, the draft, the review, filters and
 * wording. Plain functions with no Vue in them, so they can be tested on their own.
 *
 * A draft maps a setting name to its new value. `null` means "remove the override" (the environment or
 * the default applies again). A secret's new value lives in the draft only until it is submitted.
 */
export type ConfigDraft = Record<string, string | null>

export const CONFIG_GROUP_ORDER = ['Security', 'Auth', 'MFA', 'Notifications', 'Database pool', 'Throttling', 'Observability', 'Scheduling', 'Web'] as const

export const CONFIG_GROUP_ICONS: Record<string, string> = {
  'Security': 'i-lucide-shield',
  'Auth': 'i-lucide-log-in',
  'MFA': 'i-lucide-shield-check',
  'Notifications': 'i-lucide-bell',
  'Database pool': 'i-lucide-database',
  'Throttling': 'i-lucide-gauge',
  'Observability': 'i-lucide-activity',
  'Scheduling': 'i-lucide-calendar-clock',
  'Web': 'i-lucide-globe'
}

export const SOURCE_LABELS: Record<ConfigSource, string> = { env: 'Env file', override: 'Console', default: 'Default' }
export const SOURCE_HELP: Record<ConfigSource, string> = {
  env: 'The value comes from the server\'s environment (env file).',
  override: 'The value was set in this console.',
  default: 'Nothing sets it, so the built-in default applies.'
}

/** Limits of the number keys that the API enforces (`src/config/env.ts` and the web key schemas). Other numbers: 0 or more. */
export const NUMBER_LIMITS: Record<string, { min: number, max?: number }> = {
  PORT: { min: 1, max: 65_535 },
  TRUST_PROXY: { min: 0, max: 10 },
  DB_PORT: { min: 1, max: 65_535 },
  DB_POOL_SIZE: { min: 1, max: 200 },
  PASSWORD_HASH_LOG_N: { min: 10, max: 22 },
  LOGIN_MAX_ATTEMPTS: { min: 1, max: 100 },
  LOGIN_LOCKOUT_MINUTES: { min: 1, max: 1440 },
  THROTTLE_TTL_MS: { min: 1000 },
  THROTTLE_LIMIT: { min: 1 },
  AUTH_THROTTLE_LIMIT: { min: 1 },
  POLICY_CACHE_TTL_MS: { min: 0, max: 300_000 },
  AUDIT_LOG_RETENTION_DAYS: { min: 0, max: 3650 },
  upstreamTimeoutMs: { min: 1000, max: 120_000 },
  rateLimitPerMinute: { min: 10, max: 100_000 },
  loginRateLimitPerMinute: { min: 1, max: 1000 },
  sessionMaxAgeSeconds: { min: 60, max: 60 * 60 * 24 * 30 },
  refreshGraceSeconds: { min: 0, max: 120 }
}

export const VALUE_MAX_LENGTH = 4096
// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/

export function numberLimits(item: Pick<ConfigItem, 'key'>): { min: number, max?: number } {
  return NUMBER_LIMITS[item.key] ?? { min: 0 }
}

export function limitsText(item: Pick<ConfigItem, 'key'>): string {
  const { min, max } = numberLimits(item)
  return max === undefined ? `${min} or more` : `${min} to ${max}`
}

/* ---------------------------------------------------------------- lists and values */

export function splitList(value: string | null | undefined): string[] {
  return (value ?? '').split(',').map(part => part.trim()).filter(Boolean)
}

export function joinList(items: readonly string[]): string {
  return items.map(part => part.trim()).filter(Boolean).join(',')
}

/** The string shown for a current or new value. A secret has no text: use `secretText`. */
export function valueText(item: Pick<ConfigItem, 'type'>, value: string | null): string {
  if (value === null || value === '') return item.type === 'list' ? 'Empty list' : 'Not set'
  if (item.type === 'bool') return value === 'true' ? 'On' : 'Off'
  if (item.type === 'list') return splitList(value).join(', ')
  return value
}

export function secretText(item: Pick<ConfigItem, 'isSet'>): string {
  return item.isSet ? 'Set' : 'Not set'
}

/** Whether `value` is what the setting already has, so saving it would change nothing. */
export function sameValue(item: Pick<ConfigItem, 'type' | 'value'>, value: string): boolean {
  if (item.type === 'secret') return false
  if (item.type === 'list') return joinList(splitList(item.value)) === joinList(splitList(value))
  return item.value === value
}

/** What the editor starts with. A secret always starts empty. */
export function editorStart(item: Pick<ConfigItem, 'type' | 'value'>): string {
  return item.type === 'secret' ? '' : (item.value ?? '')
}

/* ---------------------------------------------------------------- validation */

/** A client-side check that mirrors what the API will check. `null` means the value is acceptable. */
export function valueIssue(item: Pick<ConfigItem, 'key' | 'type' | 'values'>, raw: string): string | null {
  if (raw.length > VALUE_MAX_LENGTH) return `Use at most ${VALUE_MAX_LENGTH} characters.`
  if (CONTROL_CHARACTERS.test(raw)) return 'Remove line breaks and other control characters.'
  switch (item.type) {
    case 'int': {
      if (!/^-?\d+$/.test(raw.trim())) return 'Enter a whole number.'
      const number = Number(raw)
      const { min, max } = numberLimits(item)
      if (!Number.isSafeInteger(number)) return 'That number is too large.'
      if (number < min) return `Use ${limitsText(item)}.`
      if (max !== undefined && number > max) return `Use ${limitsText(item)}.`
      return null
    }
    case 'bool':
      return raw === 'true' || raw === 'false' ? null : 'Choose on or off.'
    case 'enum':
      return item.values?.includes(raw) ? null : 'Choose one of the listed values.'
    case 'url': {
      try {
        const url = new URL(raw)
        return url.protocol === 'http:' || url.protocol === 'https:' ? null : 'Use an address that starts with http:// or https://.'
      } catch {
        return 'Enter a full address, for example https://example.com.'
      }
    }
    case 'secret':
      return raw.length === 0 ? 'Enter the new secret, or cancel.' : null
    case 'list':
      return splitList(raw).length === 0 && raw.trim() !== '' ? 'Enter at least one item.' : null
    default:
      return null
  }
}

/** Problems with the values in a draft, by setting name. Removing an override is always fine. */
export function draftIssues(items: readonly ConfigItem[], draft: ConfigDraft): Record<string, string> {
  const issues: Record<string, string> = {}
  for (const item of items) {
    const value = draft[item.key]
    if (value === undefined || value === null) continue
    const issue = valueIssue(item, value)
    if (issue) issues[item.key] = issue
  }
  return issues
}

/* ---------------------------------------------------------------- read-only and risk */

export const BOOTSTRAP_REASON = 'Read from the server\'s real environment before the app can reach the database. Change it in the env file and restart the server.'
export const NO_WRITE_REASON = 'Your account can view settings but not change them.'

export function readOnlyReason(item: Pick<ConfigItem, 'bootstrap'>, canWrite: boolean): string | null {
  if (item.bootstrap) return BOOTSTRAP_REASON
  return canWrite ? null : NO_WRITE_REASON
}

interface RiskRule {
  /** Warn only when the new value is this (`true`/`false`), or for any change when omitted. */
  when?: string
  note: string
}

const RISKS: Record<string, RiskRule> = {
  OTP_LIMITS_ENABLED: { when: 'false', note: 'Turns off limits on one-time codes. It must stay on in production.' },
  OTP_PEPPER: { note: 'Codes already sent stop working.' },
  CORS_ORIGINS: { note: 'A wrong list blocks browsers from calling the API.' },
  PASSWORD_HASH_LOG_N: { note: 'Changes the cost of every password check.' },
  SWAGGER_ENABLED: { when: 'true', note: 'Publishes the API documentation.' },
  AUDIT_LOG_ENABLED: { when: 'false', note: 'Stops storing the request log.' },
  DB_LOGGING: { when: 'true', note: 'Logs every SQL query, which can include personal data.' },
  EMAIL_PROVIDER: { note: 'Emails go through another provider. Check its key is set.' },
  LOGIN_MAX_ATTEMPTS: { note: 'Changes how fast accounts lock after failed sign-ins.' },
  DB_POOL_SIZE: { note: 'Too many connections can exhaust the database.' },
  appOrigins: { note: 'Origins left out lose access to the web server.' },
  turnstileSecretKey: { note: 'A wrong key blocks people from signing in.' },
  sessionMaxAgeSeconds: { note: 'Changes how long people stay signed in.' }
}

/** A short warning when this change is risky, or null. Removing an override counts as a change. */
export function riskNote(item: Pick<ConfigItem, 'key' | 'type' | 'description' | 'value'>, next: string | null): string | null {
  const rule = RISKS[item.key]
  if (rule) {
    if (rule.when === undefined) return rule.note
    return next === rule.when ? rule.note : null
  }
  // Secrets whose description already warns about a side effect ("rotating it signs everyone out").
  if (item.type === 'secret' && /\b(changing|rotating)\b/i.test(item.description)) return item.description
  return null
}

/* ---------------------------------------------------------------- draft */

/**
 * Sets (or clears) the draft entry for one setting. A value equal to the current one is not a change,
 * and neither is removing an override that does not exist.
 */
export function withDraftValue(item: ConfigItem, draft: ConfigDraft, value: string | null): ConfigDraft {
  const noChange = value === null ? item.source !== 'override' : sameValue(item, value)
  if (noChange) return withoutDraftValue(draft, item.key)
  return { ...draft, [item.key]: value }
}

export function withoutDraftValue(draft: ConfigDraft, key: string): ConfigDraft {
  return Object.fromEntries(Object.entries(draft).filter(([name]) => name !== key))
}

export function draftCount(draft: ConfigDraft): number {
  return Object.keys(draft).length
}

/** Drops draft entries for settings that no longer exist (after a reload), keeping the others. */
export function pruneDraft(items: readonly ConfigItem[], draft: ConfigDraft): ConfigDraft {
  const known = new Map(items.map(item => [item.key, item]))
  const next: ConfigDraft = {}
  for (const [key, value] of Object.entries(draft)) {
    const item = known.get(key)
    if (!item || item.bootstrap) continue
    if (value === null ? item.source === 'override' : !sameValue(item, value)) next[key] = value
  }
  return next
}

/** The draft without any secret value. The secrets' keys are returned so the page can say what to enter again. */
export function dropSecrets(items: readonly ConfigItem[], draft: ConfigDraft): { draft: ConfigDraft, dropped: string[] } {
  const secrets = new Set(items.filter(item => item.type === 'secret').map(item => item.key))
  const next: ConfigDraft = {}
  const dropped: string[] = []
  for (const [key, value] of Object.entries(draft)) {
    if (secrets.has(key) && value !== null) dropped.push(key)
    else next[key] = value
  }
  return { draft: next, dropped }
}

/* ---------------------------------------------------------------- review */

export interface ReviewRow {
  key: string
  secret: boolean
  action: 'set' | 'remove'
  /** Plain-language old value. A secret says only "Set" or "Not set". */
  from: string
  /** Plain-language new value. A secret says only "New secret". */
  to: string
  risk: string | null
  needsRestart: boolean
}

function sourceFallback(item: ConfigItem): string {
  return item.source === 'override' ? 'the env file value or the default' : valueText(item, item.value)
}

export function buildReview(items: readonly ConfigItem[], draft: ConfigDraft): ReviewRow[] {
  const byKey = new Map(items.map(item => [item.key, item]))
  const rows: ReviewRow[] = []
  for (const [key, value] of Object.entries(draft)) {
    const item = byKey.get(key)
    if (!item) continue
    const secret = item.type === 'secret'
    rows.push({
      key,
      secret,
      action: value === null ? 'remove' : 'set',
      from: secret ? secretText(item) : valueText(item, item.value),
      to: value === null ? `Back to ${sourceFallback(item)}` : secret ? 'New secret' : valueText(item, value),
      risk: riskNote(item, value),
      needsRestart: item.reload === 'restart'
    })
  }
  return rows.sort((a, b) => a.key.localeCompare(b.key))
}

export interface ChangeRequest {
  service: 'api' | 'web'
  reason: string
  changes: { key: string, value: string | null }[]
}

/** The body of `system.configChange`. Lists are saved without stray spaces. */
export function buildChangeRequest(service: 'api' | 'web', items: readonly ConfigItem[], draft: ConfigDraft, reason: string): ChangeRequest {
  const byKey = new Map(items.map(item => [item.key, item]))
  const changes = Object.entries(draft)
    .filter(([key]) => byKey.has(key))
    .map(([key, value]) => ({ key, value: value !== null && byKey.get(key)!.type === 'list' ? joinList(splitList(value)) : value }))
    .sort((a, b) => a.key.localeCompare(b.key))
  return { service, reason: reason.trim(), changes }
}

export function reasonIssue(reason: string): string | null {
  const length = reason.trim().length
  if (length < 3) return 'Write a few words on why (at least 3 characters).'
  if (length > 500) return 'Keep it under 500 characters.'
  return null
}

/* ---------------------------------------------------------------- filters */

export interface ConfigFilters {
  changed: boolean
  restart: boolean
  secret: boolean
  readonly: boolean
}

export const NO_FILTERS: ConfigFilters = { changed: false, restart: false, secret: false, readonly: false }

export const FILTER_DEFS: { key: keyof ConfigFilters, label: string, help: string }[] = [
  { key: 'changed', label: 'Changed from default', help: 'Settings set by the env file or this console' },
  { key: 'restart', label: 'Needs restart', help: 'Settings that apply only after a restart' },
  { key: 'secret', label: 'Secrets', help: 'Passwords, keys and tokens' },
  { key: 'readonly', label: 'Read-only', help: 'Settings you cannot change here' }
]

export function matchesSearch(item: Pick<ConfigItem, 'key' | 'description' | 'group' | 'source'>, search: string): boolean {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return true
  const haystack = `${item.key} ${item.key.replace(/_/g, ' ')} ${item.description} ${item.group} ${SOURCE_LABELS[item.source]}`.toLowerCase()
  return words.every(word => haystack.includes(word))
}

export function filterItems(items: readonly ConfigItem[], options: { search: string, filters: ConfigFilters, group: string | null, canWrite: boolean }): ConfigItem[] {
  const { search, filters, group, canWrite } = options
  return items.filter((item) => {
    if (group && item.group !== group) return false
    if (!matchesSearch(item, search)) return false
    if (filters.changed && item.source === 'default') return false
    if (filters.restart && item.reload !== 'restart') return false
    if (filters.secret && item.type !== 'secret') return false
    if (filters.readonly && readOnlyReason(item, canWrite) === null) return false
    return true
  })
}

export function activeFilterCount(filters: ConfigFilters): number {
  return Object.values(filters).filter(Boolean).length
}

export interface GroupCount {
  group: string
  count: number
  edited: number
}

/** The areas that have settings, in a stable order, with how many settings and unsaved edits each holds. */
export function groupCounts(items: readonly ConfigItem[], draft: ConfigDraft): GroupCount[] {
  const counts = new Map<string, GroupCount>()
  for (const item of items) {
    const entry = counts.get(item.group) ?? { group: item.group, count: 0, edited: 0 }
    entry.count += 1
    if (item.key in draft) entry.edited += 1
    counts.set(item.group, entry)
  }
  const order = (group: string) => {
    const index = (CONFIG_GROUP_ORDER as readonly string[]).indexOf(group)
    return index === -1 ? CONFIG_GROUP_ORDER.length : index
  }
  return [...counts.values()].sort((a, b) => order(a.group) - order(b.group) || a.group.localeCompare(b.group))
}

/* ---------------------------------------------------------------- history */

export interface ChangeText {
  key: string
  secret: boolean
  /** Plain-language old value; empty for a secret. */
  from: string
  to: string
  /** A secret only says "Changed". */
  summary: string | null
}

/** In the history `null` is "no override": the environment or the default applies. */
const text = (value: string | null) => (value === null ? 'No override' : value === '' ? 'Empty' : value)

/** One history line. A secret never shows a value, not even a fingerprint. */
export function changeText(change: ConfigChange): ChangeText {
  if (change.secret) return { key: change.key, secret: true, from: '', to: '', summary: 'Changed' }
  return { key: change.key, secret: false, from: text(change.from), to: text(change.to), summary: null }
}

export const STATUS_LABELS: Record<ConfigVersionStatus, string> = {
  pending: 'Waiting for approval',
  applied: 'Applied',
  rejected: 'Rejected',
  superseded: 'Replaced'
}

export const STATUS_COLORS: Record<ConfigVersionStatus, 'warning' | 'success' | 'error' | 'neutral'> = {
  pending: 'warning',
  applied: 'success',
  rejected: 'error',
  superseded: 'neutral'
}

/** The author of a version cannot approve it. */
export function canDecide(version: { createdBy: { id: string } | null, status: ConfigVersionStatus }, me: string | undefined, canWrite: boolean): { approve: boolean, reject: boolean, why: string | null } {
  if (version.status !== 'pending') return { approve: false, reject: false, why: null }
  if (!canWrite) return { approve: false, reject: false, why: 'Your account cannot approve changes.' }
  if (me && version.createdBy?.id === me) return { approve: false, reject: true, why: 'You proposed this change. Another person has to approve it.' }
  return { approve: true, reject: true, why: null }
}

/** Only an applied version can be restored. */
export function canRestore(version: { status: ConfigVersionStatus }, canWrite: boolean): boolean {
  return canWrite && version.status === 'applied'
}

/* ---------------------------------------------------------------- API errors */

function sentence(message: string): string {
  const trimmed = message.trim()
  const text = /^(must|is|has|cannot|should)\b/i.test(trimmed) ? `Value ${trimmed}` : trimmed
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}${/[.!?]$/.test(text) ? '' : '.'}`
}

/** Errors the API attached to single settings (`config_invalid`), by setting name. */
export function violationErrors(details: Record<string, unknown> | undefined): Record<string, string> {
  const list = details?.violations
  const errors: Record<string, string> = {}
  if (!Array.isArray(list)) return errors
  for (const entry of list) {
    const { key, message } = (typeof entry === 'object' && entry !== null ? entry : {}) as Record<string, unknown>
    if (typeof key !== 'string' || !key || key in errors) continue
    errors[key] = typeof message === 'string' && isPresentable(message) ? sentence(message) : 'This value is not valid.'
  }
  return errors
}
