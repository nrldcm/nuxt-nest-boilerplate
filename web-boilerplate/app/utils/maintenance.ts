import type { SystemStatus, UpcomingActivity } from '#shared/types/api'
import { formatDateTime } from './format'
import { countdown } from './relative-time'

export type MaintenanceGate = 'none' | 'page' | 'notice'

export interface GateInput {
  active: boolean
  loggedIn: boolean
  blockedByApi: boolean
  path: string
}

const SIGN_IN_PATHS = ['/login', '/oauth-result']

export function maintenanceGate({ active, loggedIn, blockedByApi, path }: GateInput): MaintenanceGate {
  if (!active && !blockedByApi) return 'none'
  if (loggedIn) return blockedByApi ? 'page' : 'none'
  return SIGN_IN_PATHS.some(prefix => path === prefix || path.startsWith(`${prefix}/`)) ? 'notice' : 'page'
}

export function featureEnabled(status: Pick<SystemStatus, 'features'> | null | undefined, key: string): boolean {
  return status?.features?.[key]?.enabled !== false
}

export function featureMessage(status: Pick<SystemStatus, 'features'> | null | undefined, key: string): string | null {
  const entry = status?.features?.[key]
  return entry && entry.enabled === false ? (entry.message ?? null) : null
}

export type BannerKind = 'countdown' | 'progress' | 'upcoming'

export interface BannerItem {
  activity: UpcomingActivity
  key: string
  kind: BannerKind
}

const HOUR = 3_600_000

export function activityKey(activity: UpcomingActivity): string {
  return activity.id ?? `${activity.title}@${activity.startsAt}`
}

export function visibleBanners(
  upcoming: readonly UpcomingActivity[] | undefined,
  dismissed: Readonly<Record<string, number>>,
  now: number
): BannerItem[] {
  const items: BannerItem[] = []
  for (const activity of upcoming ?? []) {
    const starts = new Date(activity.startsAt).getTime()
    if (Number.isNaN(starts)) continue
    const ends = activity.endsAt ? new Date(activity.endsAt).getTime() : null
    if (ends !== null && ends <= now) continue
    const key = activityKey(activity)
    const inProgress = activity.status === 'in_progress' || starts <= now
    const soon = starts - now <= HOUR
    if (!inProgress && !soon && dismissed[key] !== undefined) continue
    if (inProgress && dismissed[key] !== undefined && dismissed[key]! >= starts) continue
    items.push({ activity, key, kind: inProgress ? 'progress' : soon ? 'countdown' : 'upcoming' })
  }
  return items.sort((a, b) => new Date(a.activity.startsAt).getTime() - new Date(b.activity.startsAt).getTime())
}

function inZone(iso: string, timeZone: string | undefined): string {
  try {
    return new Intl.DateTimeFormat('en', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone }).format(new Date(iso))
  } catch {
    return formatDateTime(iso)
  }
}

/**
 * The line in the banner. The API already writes the title ("Planned update", or "Update in progress" while it
 * runs) and the plain message, so they are used as they come; only the time is added, in the activity's own zone.
 */
export function bannerText(banner: BannerItem, now: number): string {
  const { activity } = banner
  if (banner.kind === 'progress') return `${activity.title}. ${activity.message}`
  if (banner.kind === 'countdown') return `${activity.title} in ${countdown(activity.startsAt, now)}. ${activity.message}`
  return `${activity.title} on ${inZone(activity.startsAt, activity.timezone)}. ${activity.message}`
}

/** Whether anything follows the sign-in form (sign-up or a social button), which is when the "or" line belongs there. */
export function hasSignInAlternatives(signupEnabled: boolean, providers: readonly string[] | undefined): boolean {
  return signupEnabled || (providers?.length ?? 0) > 0
}
