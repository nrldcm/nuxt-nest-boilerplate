import type { AuditOutcome } from '#shared/types/api'

/** Helpers for the audit trail pages: grouping by day, retention wording, plain labels, and the old addresses. */

const heading = new Intl.DateTimeFormat('en', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })

/** The calendar day of a moment in the viewer's time zone, as a sortable key. */
export function dayKey(value: string | Date): string {
  const date = new Date(value)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** "Today", "Yesterday", or "Monday, 14 December 2026". */
export function dayHeading(value: string | Date, now: number = Date.now()): string {
  const key = dayKey(value)
  if (key === dayKey(new Date(now))) return 'Today'
  const yesterday = new Date(now)
  yesterday.setDate(yesterday.getDate() - 1)
  if (key === dayKey(yesterday)) return 'Yesterday'
  return heading.format(new Date(value))
}

export interface AuditDay<T> {
  key: string
  label: string
  items: T[]
}

/** Entries are newest first already: they stay in order, and a new group starts when the day changes. */
export function groupByDay<T extends { at: string }>(items: readonly T[], now: number = Date.now()): AuditDay<T>[] {
  const groups: AuditDay<T>[] = []
  for (const item of items) {
    if (Number.isNaN(new Date(item.at).getTime())) continue
    const key = dayKey(item.at)
    const last = groups.at(-1)
    if (last?.key === key) last.items.push(item)
    else groups.push({ key, label: dayHeading(item.at, now), items: [item] })
  }
  return groups
}

/** How long something is kept: "365 days", "1 day", or "forever" for 0. */
export function keptFor(days: number): string {
  if (days <= 0) return 'forever'
  return `${days} ${days === 1 ? 'day' : 'days'}`
}

/** "Entries older than 90 days are deleted automatically." or "Entries are kept forever." */
export function retentionSentence(days: number | null | undefined, noun = 'Entries'): string {
  if (days === null || days === undefined) return ''
  if (days <= 0) return `${noun} are kept forever.`
  return `${noun} older than ${keptFor(days)} are deleted automatically.`
}

export const OUTCOME_LABEL: Record<AuditOutcome, string> = {
  success: 'Done',
  denied: 'Not allowed',
  failure: 'Did not work'
}

export function outcomeLabel(outcome: AuditOutcome): string {
  return OUTCOME_LABEL[outcome]
}

/** An icon for the kind of thing an entry is about. */
export function targetIcon(type: string | null | undefined): string {
  switch (type) {
    case 'users': return 'i-lucide-user'
    case 'roles': return 'i-lucide-user-cog'
    case 'policies': return 'i-lucide-scale'
    case 'settings': return 'i-lucide-settings'
    case 'sso-clients': return 'i-lucide-app-window'
    case 'system': return 'i-lucide-terminal'
    case 'device': return 'i-lucide-laptop'
    default: return 'i-lucide-scroll-text'
  }
}

/** Where something happened: the device, then the network address. */
export function whereText(entry: { device: string | null, ip: string | null }): string {
  return [entry.device, entry.ip].filter(Boolean).join(' · ')
}

/** The start and the end of a calendar day typed in a date field, as moments the API understands. */
export function dayStart(value: string | undefined): string | undefined {
  if (!value) return undefined
  const date = new Date(`${value}T00:00:00`)
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString()
}

export function dayEnd(value: string | undefined): string | undefined {
  if (!value) return undefined
  const date = new Date(`${value}T23:59:59.999`)
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString()
}

const REQUEST_LOG_PARAMS = ['method', 'statusCode', 'statusClass', 'route', 'path', 'ip', 'minDurationMs', 'userId']
const EVENT_PARAMS = ['actorId', 'resourceType', 'resourceId', 'requestId']

/**
 * The addresses moved: the technical event list now lives at /audit-logs, the HTTP request log at /request-logs
 * and /audit-trail is the readable trail. A saved link that carries the filters of the old page goes to the page
 * that understands them, with its filters. Returns null when the link is fine as it is.
 */
export function legacyAuditRedirect(path: string, query: Record<string, unknown>): string | null {
  const has = (names: string[]) => names.some(name => query[name] !== undefined)
  const target = has(REQUEST_LOG_PARAMS) && path.replace(/\/$/, '') === '/audit-logs'
    ? '/request-logs'
    : has(EVENT_PARAMS) && path.replace(/\/$/, '') === '/audit-trail'
      ? '/audit-logs'
      : null
  if (!target) return null
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(query)) {
    for (const item of Array.isArray(value) ? value : [value]) if (typeof item === 'string') search.append(key, item)
  }
  const text = search.toString()
  return text ? `${target}?${text}` : target
}
