import type { Session, SessionEndReason, SessionStatus } from '#shared/types/api'
import { relativeTime } from './relative-time'

/** The API calls a session "active" or "idle" only while it was seen in the last 90 seconds, and "active" only after input in the last 5 minutes. */
export const SEEN_WITHIN_MS = 90_000
export const ACTIVE_WITHIN_MS = 5 * 60_000

export type SessionAudience = 'self' | 'admin'
export type StatusColor = 'success' | 'warning' | 'neutral' | 'error'

export interface StatusInfo {
  label: string
  icon: string
  color: StatusColor
}

function time(value: string | null | undefined): number {
  const parsed = value ? Date.parse(value) : Number.NaN
  return Number.isNaN(parsed) ? Number.NaN : parsed
}

/**
 * How far this computer's clock is from the server's, in milliseconds (server minus here).
 * Add it to `Date.now()` to get the server's time, so a wrong computer clock never shows a wrong status.
 */
export function clockOffset(serverTime: string | null | undefined, clientNow: number = Date.now()): number {
  const server = time(serverTime)
  return Number.isNaN(server) ? 0 : server - clientNow
}

export function serverNow(offset: number, clientNow: number = Date.now()): number {
  return clientNow + offset
}

export function isEnded(session: Pick<Session, 'endedAt' | 'status'>): boolean {
  return session.endedAt !== null || session.status === 'terminated' || session.status === 'expired'
}

/**
 * The status at `now` (server time), worked out with the API's own rules, so it stays right between two refreshes.
 * An ended session never comes back to life.
 */
export function liveStatus(session: Pick<Session, 'status' | 'endedAt' | 'endReason' | 'expiresAt' | 'lastSeenAt' | 'lastActiveAt'>, now: number): SessionStatus {
  if (session.status === 'expired' || (session.endedAt !== null && session.endReason === 'expired')) return 'expired'
  if (session.status === 'terminated' || session.endedAt !== null) return 'terminated'
  const expires = time(session.expiresAt)
  if (!Number.isNaN(expires) && expires <= now) return 'expired'
  const seen = time(session.lastSeenAt)
  if (Number.isNaN(seen) || now - seen >= SEEN_WITHIN_MS) return 'offline'
  const active = time(session.lastActiveAt)
  return !Number.isNaN(active) && now - active < ACTIVE_WITHIN_MS ? 'active' : 'idle'
}

const STATUS: Record<SessionStatus, StatusInfo> = {
  active: { label: 'Active now', icon: 'i-lucide-activity', color: 'success' },
  idle: { label: 'Idle', icon: 'i-lucide-moon', color: 'warning' },
  offline: { label: 'Offline', icon: 'i-lucide-wifi-off', color: 'neutral' },
  terminated: { label: 'Signed out', icon: 'i-lucide-log-out', color: 'error' },
  expired: { label: 'Expired', icon: 'i-lucide-timer-off', color: 'neutral' }
}

export function statusInfo(status: SessionStatus): StatusInfo {
  return STATUS[status]
}

/** "a few seconds", "12 minutes", "3 hours", "2 days": how long ago something was, in plain words. */
export function durationWords(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000))
  if (seconds < 60) return 'a few seconds'
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} ${hours === 1 ? 'hour' : 'hours'}`
  const days = Math.floor(hours / 24)
  return `${days} ${days === 1 ? 'day' : 'days'}`
}

/** What goes next to the status: "Active now", "Idle for 12 minutes", "Offline for 3 hours", "Signed out", "Expired". */
export function statusText(session: Pick<Session, 'lastSeenAt' | 'lastActiveAt'>, status: SessionStatus, now: number): string {
  const info = STATUS[status]
  if (status === 'idle') return `Idle for ${durationWords(now - time(session.lastActiveAt))}`
  if (status === 'offline') return `Offline for ${durationWords(now - time(session.lastSeenAt))}`
  return info.label
}

/** A time in the past as "5 minutes ago", measured against the server's clock and never in the future. */
export function ago(value: string | null | undefined, now: number): string {
  const at = time(value)
  if (Number.isNaN(at)) return ''
  return relativeTime(new Date(Math.min(at, now)), now)
}

const END_REASONS: Record<SessionEndReason, { self: string, admin: string }> = {
  logout: { self: 'Signed out on that device', admin: 'Signed out on that device' },
  revoked_by_user: { self: 'You signed it out', admin: 'The person signed it out' },
  revoked_by_admin: { self: 'An administrator signed it out', admin: 'An administrator signed it out' },
  expired: { self: 'The sign-in ran out', admin: 'The sign-in ran out' },
  password_changed: { self: 'Signed out when the password was changed', admin: 'Signed out when the password was changed' },
  mfa_reset: { self: 'Signed out when the extra verification was reset', admin: 'Signed out when the extra verification was reset' },
  refresh_reuse: { self: 'Signed out for your safety after unusual activity', admin: 'Signed out for safety after unusual activity' },
  suspended: { self: 'Signed out because the account was suspended', admin: 'Signed out because the account was suspended' }
}

export function endReasonText(reason: SessionEndReason | null | undefined, audience: SessionAudience = 'self'): string {
  return reason ? END_REASONS[reason]?.[audience] ?? 'Signed out' : 'Signed out'
}

const FIRST_FACTOR: Record<string, string> = { password: 'a password', google: 'Google', facebook: 'Facebook', sso: 'single sign-on' }
const SECOND_FACTOR: Record<string, string> = { sms: 'a text message', email: 'an email code', totp: 'an authenticator app', backup: 'a backup code', approve: 'an approval on another device', passkey: 'a passkey', inapp: 'the in-app authenticator' }

/** "Signed in with a password and a text message". */
export function signInText(session: Pick<Session, 'authMethod' | 'mfaMethod'>): string {
  const first = FIRST_FACTOR[session.authMethod] ?? 'your account'
  const second = session.mfaMethod ? SECOND_FACTOR[session.mfaMethod] : undefined
  return `Signed in with ${first}${second ? ` and ${second}` : ''}`
}

export function deviceIcon(type: Session['deviceType']): string {
  switch (type) {
    case 'mobile': return 'i-lucide-smartphone'
    case 'tablet': return 'i-lucide-tablet'
    case 'desktop': return 'i-lucide-monitor'
    default: return 'i-lucide-globe'
  }
}

/** The app a session was issued to (single sign-on), or null for a sign-in to this server. */
export function sessionApp(session: Pick<Session, 'app'>): Session['app'] {
  return session.app ?? null
}

/**
 * What a session is called: "Signed in to Billing" for an app, "Chrome on Windows" for a device.
 * An app that no longer exists keeps the API's own wording ("An app that was removed").
 */
export function sessionTitle(session: Pick<Session, 'app' | 'label' | 'browser' | 'os'>): string {
  const app = sessionApp(session)
  if (!app) return deviceTitle(session)
  return app.removed ? app.name : `Signed in to ${app.name}`
}

export function sessionIcon(session: Pick<Session, 'app' | 'deviceType'>): string {
  return sessionApp(session) ? 'i-lucide-app-window' : deviceIcon(session.deviceType)
}

/**
 * Whether the browser, system, place and address of a session mean something to the person.
 * An app that signs in from its own server (or one that was removed, so nothing is known) would show that server's.
 */
export function showsDeviceDetails(session: Pick<Session, 'app'>): boolean {
  const app = sessionApp(session)
  return !app || !app.serverSide
}

/** The line under the title for an app session, where there is no sign-in method to talk about. */
export function appAccessText(session: Pick<Session, 'app'>): string | null {
  const app = sessionApp(session)
  if (!app) return null
  return app.removed ? 'This app was removed. You can still sign this session out.' : 'This app can use your account until you sign it out.'
}

/** "Chrome on Windows", with a fallback for a browser or system that could not be recognised. */
export function deviceTitle(session: Pick<Session, 'label' | 'browser' | 'os'>): string {
  if (session.label) return session.label
  const parts = [session.browser, session.os].filter(Boolean)
  return parts.length === 2 ? `${parts[0]} on ${parts[1]}` : parts[0] ?? 'Unknown device'
}

export function locationText(session: Pick<Session, 'location'>): string {
  return session.location?.label || 'Location unknown'
}

/** The current session first, then the others in the order they came; ended sessions keep their order. */
export function currentFirst<T extends { current: boolean }>(items: readonly T[]): T[] {
  return [...items.filter(item => item.current), ...items.filter(item => !item.current)]
}

/** Merges a refreshed first page with the pages loaded later, without repeating a session. */
export function mergePages<T extends { id: string }>(first: readonly T[], more: readonly T[]): T[] {
  const seen = new Set(first.map(item => item.id))
  return [...first, ...more.filter(item => !seen.has(item.id))]
}
