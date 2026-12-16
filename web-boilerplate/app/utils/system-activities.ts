import type { ActivityPage, ActivityChannel, ActivityImpact, ActivityStatus, ActivityType, ScheduledActivity } from '#shared/types/schedule'
import { ACTIVITY_MAX_AFFECTED, ACTIVITY_MAX_REMINDERS, ACTIVITY_MESSAGE_MAX, ACTIVITY_REASON_MAX, ACTIVITY_REASON_MIN, ACTIVITY_TITLE_MAX, ACTIVITY_TITLE_MIN } from '#shared/rpc/system-activities'
import type { OpInput } from '#shared/rpc/contract'
import type { ErrorInfo } from './rpc-error'

/* ----- plain words for the kinds, states and effects */

export interface ActivityTypeInfo {
  label: string
  icon: string
  /** One sentence that says what happens, for the person scheduling it. */
  help: string
  /** Needs an end time. */
  needsEnd: boolean
  /** Restarting servers or changing settings needs the system console and its own permission. */
  needs: 'restart' | 'config' | null
}

export const ACTIVITY_TYPE_INFO: Record<ActivityType, ActivityTypeInfo> = {
  update: { label: 'Update', icon: 'i-lucide-rocket', help: 'A new version you put out yourself. People are told ahead of time. Nothing is changed for you.', needsEnd: false, needs: null },
  maintenance: { label: 'Maintenance', icon: 'i-lucide-wrench', help: 'Maintenance mode is turned on when it starts and off when it ends.', needsEnd: true, needs: null },
  feature_downtime: { label: 'Turn features off', icon: 'i-lucide-toggle-left', help: 'The features you choose are switched off when it starts and back on when it ends.', needsEnd: true, needs: null },
  restart: { label: 'Restart', icon: 'i-lucide-rotate-cw', help: 'The servers you choose are restarted when it starts.', needsEnd: false, needs: 'restart' },
  config_change: { label: 'Settings change', icon: 'i-lucide-sliders-horizontal', help: 'A saved version of the settings is applied when it starts. The servers restart if a setting needs it.', needsEnd: false, needs: 'config' },
  custom: { label: 'Announcement', icon: 'i-lucide-megaphone', help: 'A notice only, such as an office closing. Nothing changes in the app.', needsEnd: false, needs: null }
}

export const ACTIVITY_TYPE_ORDER: ActivityType[] = ['update', 'maintenance', 'feature_downtime', 'restart', 'config_change', 'custom']

export function activityTypeLabel(type: ActivityType): string {
  return ACTIVITY_TYPE_INFO[type]?.label ?? 'Activity'
}

export interface ActivityStatusInfo {
  label: string
  icon: string
  color: 'info' | 'warning' | 'success' | 'neutral' | 'error'
}

export const ACTIVITY_STATUS_INFO: Record<ActivityStatus, ActivityStatusInfo> = {
  scheduled: { label: 'Scheduled', icon: 'i-lucide-calendar-clock', color: 'info' },
  in_progress: { label: 'Happening now', icon: 'i-lucide-loader', color: 'warning' },
  completed: { label: 'Done', icon: 'i-lucide-circle-check', color: 'success' },
  cancelled: { label: 'Cancelled', icon: 'i-lucide-circle-slash', color: 'neutral' },
  failed: { label: 'Did not run', icon: 'i-lucide-circle-alert', color: 'error' }
}

export function activityStatusInfo(status: ActivityStatus): ActivityStatusInfo {
  return ACTIVITY_STATUS_INFO[status] ?? { label: status, icon: 'i-lucide-circle', color: 'neutral' }
}

export const IMPACT_LABELS: Record<ActivityImpact, string> = {
  none: 'No effect',
  slow: 'The app may be slow',
  partial: 'Some things will not work',
  unavailable: 'The app will not be available'
}

/** What the API assumes when no effect is chosen. */
export const USUAL_IMPACT: Record<ActivityType, ActivityImpact> = {
  restart: 'unavailable',
  config_change: 'unavailable',
  maintenance: 'unavailable',
  update: 'unavailable',
  feature_downtime: 'partial',
  custom: 'none'
}

export const REMINDER_PRESETS = [10_080, 1440, 360, 60, 15, 5] as const

export function reminderLabel(minutes: number): string {
  if (minutes % 10_080 === 0) return minutes === 10_080 ? '1 week before' : `${minutes / 10_080} weeks before`
  if (minutes % 1440 === 0) return minutes === 1440 ? '1 day before' : `${minutes / 1440} days before`
  if (minutes % 60 === 0) return minutes === 60 ? '1 hour before' : `${minutes / 60} hours before`
  return minutes === 1 ? '1 minute before' : `${minutes} minutes before`
}

export const CHANNEL_LABELS: Record<ActivityChannel, string> = { email: 'Email', sms: 'Text message' }

/* ----- time zones: a time is typed as the wall clock of the chosen zone */

export function browserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  } catch {
    return 'UTC'
  }
}

export function timeZoneOptions(include: readonly string[] = []): string[] {
  let names: string[]
  try {
    names = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : []
  } catch {
    names = []
  }
  return [...new Set(['UTC', ...names, ...include.filter(Boolean)])].sort((a, b) => a.localeCompare(b))
}

/** "Manila time" for Asia/Manila: the way people say it. */
export function zoneLabel(timeZone: string): string {
  if (timeZone === 'UTC') return 'UTC'
  const city = timeZone.split('/').pop() ?? timeZone
  return `${city.replaceAll('_', ' ')} time`
}

const LOCAL_INPUT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/

function offsetAt(at: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit'
  }).formatToParts(new Date(at))
  const get = (type: string) => Number(parts.find(part => part.type === type)?.value)
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour') % 24, get('minute'), get('second'))
  return asUtc - Math.floor(at / 1000) * 1000
}

/** The moment a wall-clock time ("2026-12-15T22:00") is in a time zone, as an ISO string; null when it is not a time. */
export function zonedToIso(local: string, timeZone: string): string | null {
  const match = LOCAL_INPUT.exec(local)
  if (!match) return null
  const [year, month, day, hour, minute] = match.slice(1).map(Number) as [number, number, number, number, number]
  const wall = Date.UTC(year, month - 1, day, hour, minute)
  if (Number.isNaN(wall)) return null
  const check = new Date(wall)
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null
  try {
    let at = wall - offsetAt(wall, timeZone)
    const again = offsetAt(at, timeZone)
    if (wall - again !== at) at = wall - again
    return new Date(at).toISOString()
  } catch {
    return null
  }
}

/** The wall-clock time ("2026-12-15T22:00") of a moment in a time zone, for a date and time field. */
export function isoToZoned(iso: string | null | undefined, timeZone: string): string {
  if (!iso) return ''
  const at = Date.parse(iso)
  if (Number.isNaN(at)) return ''
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'
    }).formatToParts(new Date(at))
    const get = (type: string) => parts.find(part => part.type === type)?.value ?? '00'
    return `${get('year')}-${get('month')}-${get('day')}T${get('hour') === '24' ? '00' : get('hour')}:${get('minute')}`
  } catch {
    return ''
  }
}

/** "Tue, Dec 15, 10:00 PM" in a time zone. */
export function formatInZone(iso: string | null | undefined, timeZone: string): string {
  if (!iso) return '-'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '-'
  try {
    return new Intl.DateTimeFormat('en', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone }).format(date)
  } catch {
    return '-'
  }
}

/** When it happens, in the activity's own zone: "Tue, Dec 15, 10:00 PM to 10:15 PM (Manila time)". */
export function activityWhen(activity: Pick<ScheduledActivity, 'startsAt' | 'endsAt' | 'timezone'>): string {
  const start = formatInZone(activity.startsAt, activity.timezone)
  if (!activity.endsAt) return `${start} (${zoneLabel(activity.timezone)})`
  const sameDay = isoToZoned(activity.startsAt, activity.timezone).slice(0, 10) === isoToZoned(activity.endsAt, activity.timezone).slice(0, 10)
  const end = sameDay
    ? new Intl.DateTimeFormat('en', { hour: 'numeric', minute: '2-digit', timeZone: activity.timezone }).format(new Date(activity.endsAt))
    : formatInZone(activity.endsAt, activity.timezone)
  return `${start} to ${end} (${zoneLabel(activity.timezone)})`
}

/** "How long it lasts" in words, or null without an end. */
export function lengthText(startsAt: string, endsAt: string | null): string | null {
  if (!endsAt) return null
  const minutes = Math.round((Date.parse(endsAt) - Date.parse(startsAt)) / 60_000)
  if (!Number.isFinite(minutes) || minutes <= 0) return null
  if (minutes < 60) return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  if (hours < 24) return `${hours} ${hours === 1 ? 'hour' : 'hours'}${rest ? ` ${rest} min` : ''}`
  const days = Math.floor(hours / 24)
  return `${days} ${days === 1 ? 'day' : 'days'}${hours % 24 ? ` ${hours % 24} h` : ''}`
}

/* ----- the form */

export interface ActivityForm {
  type: ActivityType
  title: string
  /** Wall-clock time in `timezone`, as a date and time field holds it. */
  startsAt: string
  hasEnd: boolean
  endsAt: string
  timezone: string
  /** Empty: the usual effect for the kind. */
  impact: ActivityImpact | ''
  /** Plain names of what is affected, shown to people. */
  affected: string[]
  /** Features switched off, for "Turn features off". */
  features: string[]
  audience: 'all' | 'roles'
  roles: string[]
  message: string
  email: boolean
  sms: boolean
  reminders: number[]
  service: 'api' | 'web'
  mode: 'rolling' | 'all'
  version: number | null
  restart: 'rolling' | 'all' | 'none'
}

export function emptyForm(timeZone: string = browserTimeZone()): ActivityForm {
  return {
    type: 'update',
    title: '',
    startsAt: '',
    hasEnd: false,
    endsAt: '',
    timezone: timeZone,
    impact: '',
    affected: [],
    features: [],
    audience: 'all',
    roles: [],
    message: '',
    email: false,
    sms: false,
    reminders: [1440, 60, 15],
    service: 'api',
    mode: 'rolling',
    version: null,
    restart: 'rolling'
  }
}

export function formFromActivity(activity: ScheduledActivity): ActivityForm {
  return {
    type: activity.type,
    title: activity.title,
    startsAt: isoToZoned(activity.startsAt, activity.timezone),
    hasEnd: activity.endsAt !== null,
    endsAt: isoToZoned(activity.endsAt, activity.timezone),
    timezone: activity.timezone,
    impact: activity.impact,
    affected: [...activity.affected],
    features: [...(activity.payload.features ?? [])],
    audience: activity.audience === 'all' ? 'all' : 'roles',
    roles: activity.audience === 'all' ? [] : [...activity.audience],
    message: activity.message ?? '',
    email: activity.channels.includes('email'),
    sms: activity.channels.includes('sms'),
    reminders: [...activity.reminders].sort((a, b) => b - a),
    service: activity.payload.service ?? 'api',
    mode: activity.payload.mode ?? 'rolling',
    version: activity.payload.version ?? null,
    restart: activity.payload.restart ?? 'rolling'
  }
}

const MAX_LEAD_MS = 366 * 24 * 3_600_000
const MAX_LENGTH_MS = 14 * 24 * 3_600_000

export type FormIssues = Partial<Record<'title' | 'startsAt' | 'endsAt' | 'timezone' | 'features' | 'version' | 'roles' | 'message' | 'affected' | 'reminders', string>>

export interface IssueOptions {
  /** The start of the activity being edited: a start that did not change is not refused for being in the past. */
  originalStartsAt?: string
}

/** What is wrong with the form, in plain words, before anything is sent. Empty when it can be previewed and saved. */
export function formIssues(form: ActivityForm, now: number = Date.now(), options: IssueOptions = {}): FormIssues {
  const issues: FormIssues = {}
  const title = form.title.trim()
  if (title.length < ACTIVITY_TITLE_MIN) issues.title = `Give it a name of at least ${ACTIVITY_TITLE_MIN} characters.`
  else if (title.length > ACTIVITY_TITLE_MAX) issues.title = `Keep the name under ${ACTIVITY_TITLE_MAX} characters.`

  const zoneKnown = form.timezone !== '' && zonedToIso('2026-01-01T00:00', form.timezone) !== null
  if (!zoneKnown) issues.timezone = 'Choose a time zone.'

  const start = zoneKnown ? zonedToIso(form.startsAt, form.timezone) : null
  const info = ACTIVITY_TYPE_INFO[form.type]
  if (!form.startsAt) issues.startsAt = 'Choose when it starts.'
  else if (zoneKnown && !start) issues.startsAt = 'That is not a valid date and time.'
  else if (start) {
    const unchanged = options.originalStartsAt !== undefined && Date.parse(options.originalStartsAt) === Date.parse(start)
    if (!unchanged && Date.parse(start) <= now) issues.startsAt = 'The start must be in the future.'
    else if (Date.parse(start) - now > MAX_LEAD_MS) issues.startsAt = 'The start can be at most a year from now.'
  }

  const wantsEnd = info.needsEnd || form.hasEnd
  if (wantsEnd) {
    const end = zoneKnown ? zonedToIso(form.endsAt, form.timezone) : null
    if (!form.endsAt) issues.endsAt = 'Choose when it ends.'
    else if (zoneKnown && !end) issues.endsAt = 'That is not a valid date and time.'
    else if (start && end) {
      if (Date.parse(end) <= Date.parse(start)) issues.endsAt = 'The end must be after the start.'
      else if (Date.parse(end) - Date.parse(start) > MAX_LENGTH_MS) issues.endsAt = 'It cannot last longer than 14 days.'
    }
  }

  if (form.type === 'feature_downtime' && form.features.length === 0) issues.features = 'Choose at least one feature to turn off.'
  if (form.type === 'config_change' && (!Number.isInteger(form.version) || (form.version ?? 0) < 1)) issues.version = 'Enter the number of the saved settings version to apply.'
  if (form.audience === 'roles' && form.roles.length === 0) issues.roles = 'Choose who should be told, or choose everyone.'
  if (form.message.trim().length > ACTIVITY_MESSAGE_MAX) issues.message = `Keep the note under ${ACTIVITY_MESSAGE_MAX} characters.`
  if (form.affected.length > ACTIVITY_MAX_AFFECTED || form.affected.some(name => name.trim().length > 80)) issues.affected = `List up to ${ACTIVITY_MAX_AFFECTED} short names.`
  if (form.reminders.length > ACTIVITY_MAX_REMINDERS) issues.reminders = `Choose at most ${ACTIVITY_MAX_REMINDERS} reminders.`
  return issues
}

export type ActivityBody = OpInput<'system.activityCreate'>

function payloadOf(form: ActivityForm): Record<string, unknown> {
  switch (form.type) {
    case 'restart': return { service: form.service, mode: form.mode }
    case 'config_change': return { service: form.service, version: form.version ?? 0, restart: form.restart }
    case 'feature_downtime': return { features: [...form.features] }
    default: return {}
  }
}

function channelsOf(form: ActivityForm): ActivityChannel[] {
  return [...(form.email ? ['email' as const] : []), ...(form.sms ? ['sms' as const] : [])]
}

/** The request for the preview and for saving. Call it only when `formIssues` is empty. */
export function buildBody(form: ActivityForm): ActivityBody | null {
  const startsAt = zonedToIso(form.startsAt, form.timezone)
  if (!startsAt) return null
  const wantsEnd = ACTIVITY_TYPE_INFO[form.type].needsEnd || form.hasEnd
  const endsAt = wantsEnd ? zonedToIso(form.endsAt, form.timezone) : null
  if (wantsEnd && !endsAt) return null
  const message = form.message.trim()
  return {
    type: form.type,
    title: form.title.trim(),
    startsAt,
    ...(endsAt ? { endsAt } : {}),
    timezone: form.timezone,
    audience: form.audience === 'all' ? 'all' : [...form.roles],
    ...(form.impact ? { impact: form.impact } : {}),
    affected: form.affected.map(name => name.trim()).filter(Boolean),
    ...(message ? { message } : {}),
    channels: channelsOf(form),
    reminders: [...new Set(form.reminders)].sort((a, b) => b - a),
    payload: payloadOf(form)
  } as ActivityBody
}

type Changes = Omit<OpInput<'system.activityUpdate'>, 'id'>

const sameList = (a: readonly (string | number)[], b: readonly (string | number)[]) => a.length === b.length && a.every((value, index) => value === b[index])
const sorted = <T extends string | number>(list: readonly T[]) => [...list].sort()

/** Only what differs from the saved activity, so a save that changes nothing is noticed before it is sent. Null when nothing changed. */
export function buildPatch(form: ActivityForm, original: ScheduledActivity): Changes | null {
  const body = buildBody(form)
  if (!body) return null
  const changes: Record<string, unknown> = {}
  if (body.title !== original.title) changes.title = body.title
  if (Date.parse(body.startsAt) !== Date.parse(original.startsAt)) changes.startsAt = body.startsAt
  const endsAt = body.endsAt ?? null
  if ((endsAt === null) !== (original.endsAt === null) || (endsAt !== null && Date.parse(endsAt) !== Date.parse(original.endsAt!))) changes.endsAt = endsAt
  if (body.timezone !== original.timezone) changes.timezone = body.timezone
  const audience = body.audience
  const sameAudience = audience === 'all' ? original.audience === 'all' : Array.isArray(original.audience) && sameList(sorted(audience ?? []), sorted(original.audience))
  if (!sameAudience) changes.audience = audience
  const impact = body.impact ?? USUAL_IMPACT[form.type]
  if (impact !== original.impact) changes.impact = impact
  if (!sameList(body.affected ?? [], original.affected)) changes.affected = body.affected
  const message = body.message ?? null
  if (message !== original.message) changes.message = message
  if (!sameList(sorted(body.channels ?? []), sorted(original.channels))) changes.channels = body.channels
  if (!sameList(body.reminders ?? [], [...original.reminders].sort((a, b) => b - a))) changes.reminders = body.reminders
  const payload = body.payload as Record<string, unknown>
  const before = original.payload as Record<string, unknown>
  const payloadChanges: Record<string, unknown> = {}
  for (const key of Object.keys(payload)) {
    const next = payload[key]
    const prev = before[key]
    const equal = Array.isArray(next) && Array.isArray(prev) ? sameList(sorted(next as string[]), sorted(prev as string[])) : next === prev
    if (!equal) payloadChanges[key] = next
  }
  if (Object.keys(payloadChanges).length > 0) changes.payload = payloadChanges
  return Object.keys(changes).length > 0 ? changes as Changes : null
}

/** What the person typed, as one line under the field: that moment in the activity's zone and in the browser's. */
export function timeEcho(local: string, timeZone: string, browserZone: string = browserTimeZone()): string | null {
  const iso = zonedToIso(local, timeZone)
  if (!iso) return null
  const there = `${formatInZone(iso, timeZone)} (${zoneLabel(timeZone)})`
  if (timeZone === browserZone) return there
  return `${there}, which is ${formatInZone(iso, browserZone)} for you`
}

/* ----- the lists */

export type ActivityTab = 'upcoming' | 'past'

export const UPCOMING_STATUSES = ['in_progress', 'scheduled'] as const
export const PAST_STATUSES = ['completed', 'cancelled', 'failed'] as const

/** Several pages (one per status) as one list, ordered by start time. */
export function mergeActivities(pages: ReadonlyArray<ActivityPage | null | undefined>, order: 'asc' | 'desc', limit: number): ScheduledActivity[] {
  const items = pages.flatMap(page => page?.items ?? [])
  const unique = [...new Map(items.map(item => [item.id, item])).values()]
  unique.sort((a, b) => {
    const difference = Date.parse(a.startsAt) - Date.parse(b.startsAt)
    return order === 'asc' ? difference : -difference
  })
  return unique.slice(0, limit)
}

export function totalActivities(pages: ReadonlyArray<ActivityPage | null | undefined>): number {
  return pages.reduce((sum, page) => sum + (page?.total ?? 0), 0)
}

/** What can still be done with an activity. Everything is locked once it starts. */
export function canChange(activity: Pick<ScheduledActivity, 'status'>): boolean {
  return activity.status === 'scheduled'
}

export type ApprovalState = 'none' | 'approved' | 'can_approve' | 'waiting_for_other'

export function approvalState(activity: Pick<ScheduledActivity, 'requiresApproval' | 'approvedBy' | 'status' | 'createdBy'>, meId: string | undefined): ApprovalState {
  if (!activity.requiresApproval) return 'none'
  if (activity.approvedBy) return 'approved'
  if (activity.status !== 'scheduled') return 'none'
  return meId && activity.createdBy?.id === meId ? 'waiting_for_other' : 'can_approve'
}

export function approvalText(activity: Pick<ScheduledActivity, 'requiresApproval' | 'approvedBy' | 'status' | 'createdBy'>, meId: string | undefined): string | null {
  switch (approvalState(activity, meId)) {
    case 'approved': return `Approved by ${activity.approvedBy?.name ?? 'someone else'}.`
    case 'can_approve': return 'Waiting for a second person to approve it. People are told once it is approved.'
    case 'waiting_for_other': return 'Waiting for another person to approve it. You cannot approve your own. People are told once it is approved.'
    default: return null
  }
}

export function audienceText(audience: ScheduledActivity['audience']): string {
  return audience === 'all' ? 'Everyone' : `People with the role ${audience.join(', ')}`
}

const OUTCOMES: Record<string, string> = {
  'announced': 'The notice went out.',
  'completed': 'Finished.',
  'restart-requested': 'The restart was started.',
  'applied': 'The settings were applied.',
  'applied-and-restarting': 'The settings were applied and the servers restarted.',
  'nothing-to-change': 'The settings were already as chosen, so nothing changed.',
  'already-on': 'Maintenance mode was already on, so nothing changed.',
  'maintenance-on': 'Maintenance mode was turned on.',
  'maintenance-off': 'Maintenance mode was turned off.',
  'features-off': 'The features were turned off.',
  'features-on': 'The features were turned back on.',
  'failed': 'It did not run.'
}

/** What happened, for a finished activity. */
export function resultText(activity: Pick<ScheduledActivity, 'status' | 'result' | 'cancelledReason'>): string | null {
  if (activity.status === 'cancelled') return activity.cancelledReason ? `Cancelled: ${activity.cancelledReason}` : 'Cancelled.'
  const outcome = activity.result?.outcome
  if (activity.status === 'failed') return OUTCOMES.failed ?? null
  return outcome ? OUTCOMES[outcome] ?? null : null
}

/* ----- problems, in plain words */

const PROBLEMS: Record<string, string> = {
  starts_in_past: 'The start time has already passed. Choose a time in the future.',
  starts_too_far: 'The start can be at most a year from now.',
  ends_before_start: 'The end must be after the start.',
  ends_required: 'This kind of activity needs an end time.',
  too_long: 'It cannot last longer than 14 days.',
  unknown_features: 'One of the features you chose is not known any more. Choose again.',
  unknown_roles: 'One of the roles you chose does not exist any more. Choose again.',
  unknown_config_version: 'That settings version does not exist or was never applied. Check the History tab.',
  version_required: 'Enter the number of the saved settings version to apply.',
  console_disabled: 'The system console is turned off, so restarts and settings changes cannot be planned.',
  activity_locked: 'It has already started, so it can no longer be changed.',
  activity_changed: 'It was changed or started in the meantime. Reload and try again.',
  activity_not_found: 'That activity does not exist any more.',
  not_pending: 'It is not waiting for approval.',
  activity_expired: 'Its start time has passed, so it can no longer be approved.',
  self_approval: 'You cannot approve your own plan. Ask another developer.',
  no_changes: 'Nothing was changed.',
  schedule_unavailable: 'Planned activities are not set up on this server yet. Ask whoever runs it to finish the setup.',
  forbidden: 'You do not have permission for this kind of activity.',
  payload_mismatch: 'That setting does not belong to this kind of activity.'
}

export function activityProblem(info: Pick<ErrorInfo, 'errorCode' | 'message' | 'status'>): string {
  if (info.errorCode && PROBLEMS[info.errorCode]) return PROBLEMS[info.errorCode]!
  if (info.status === 503) return PROBLEMS.schedule_unavailable!
  return info.message
}

/** Whether the problem came from the plan itself (shown next to the form) and not from the connection or the server. */
export function isPlanProblem(info: Pick<ErrorInfo, 'status'>): boolean {
  return info.status === 400 || info.status === 403 || info.status === 404 || info.status === 409 || info.status === 503
}

export function cancelReasonIssue(value: string): string | null {
  const length = value.trim().length
  if (length < ACTIVITY_REASON_MIN) return `Say why in at least ${ACTIVITY_REASON_MIN} characters.`
  if (length > ACTIVITY_REASON_MAX) return `Keep it under ${ACTIVITY_REASON_MAX} characters.`
  return null
}
