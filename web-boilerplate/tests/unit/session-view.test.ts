import { describe, expect, it } from 'vitest'
import type { Session } from '../../shared/types/api'
import {
  ACTIVE_WITHIN_MS, SEEN_WITHIN_MS, ago, clockOffset, currentFirst, deviceIcon, deviceTitle, durationWords, endReasonText, isEnded, liveStatus, locationText,
  mergePages, serverNow, showsDeviceDetails, signInText, appAccessText, sessionIcon, sessionTitle, statusInfo, statusText
} from '../../app/utils/session-view'

const T = Date.parse('2026-06-01T12:00:00.000Z')
const iso = (offsetMs: number) => new Date(T + offsetMs).toISOString()

function session(patch: Partial<Session> = {}): Session {
  return {
    id: 'sess-aaaa1111', userId: 'u1', current: false, status: 'active', endReason: null, label: 'Chrome on Windows', browser: 'Chrome', os: 'Windows', deviceType: 'desktop',
    ip: '203.0.113.7', ipFirst: '203.0.113.7', location: { country: 'PH', countryName: 'Philippines', region: 'Metro Manila', city: 'Manila', label: 'Manila, Metro Manila, Philippines' },
    authMethod: 'password', mfaMethod: 'sms', app: null, createdAt: iso(-3_600_000), lastSeenAt: iso(-10_000), lastActiveAt: iso(-20_000), expiresAt: iso(86_400_000), endedAt: null,
    ...patch
  }
}

describe('session clock', () => {
  it('measures how far this computer is from the server, and corrects for it', () => {
    // The computer thinks it is two hours earlier than the server.
    const computer = T - 2 * 3_600_000
    const offset = clockOffset(iso(0), computer)
    expect(offset).toBe(2 * 3_600_000)
    expect(serverNow(offset, computer + 5_000)).toBe(T + 5_000)
  })

  it('treats a missing or broken server time as no difference', () => {
    expect(clockOffset(undefined, 1000)).toBe(0)
    expect(clockOffset('not a date', 1000)).toBe(0)
  })

  it('a wrong computer clock does not change the status or the times shown', () => {
    const s = session({ lastSeenAt: iso(-30_000), lastActiveAt: iso(-60_000), createdAt: iso(-2 * 3_600_000) })
    for (const skew of [-5 * 86_400_000, 0, 3 * 3_600_000, 40 * 86_400_000]) {
      const computer = T + skew
      const now = serverNow(clockOffset(iso(0), computer), computer)
      expect(liveStatus(s, now), `skew ${skew}`).toBe('active')
      expect(ago(s.createdAt, now), `skew ${skew}`).toBe('2 hours ago')
    }
    // Without the correction a computer that is far ahead would call the same session expired.
    expect(liveStatus(s, T + 40 * 86_400_000)).toBe('expired')
  })
})

describe('liveStatus', () => {
  it('follows the API rules for active, idle and offline', () => {
    expect(liveStatus(session(), T)).toBe('active')
    expect(liveStatus(session({ lastActiveAt: iso(-ACTIVE_WITHIN_MS) }), T)).toBe('idle')
    expect(liveStatus(session({ lastActiveAt: iso(-ACTIVE_WITHIN_MS + 1000) }), T)).toBe('active')
    expect(liveStatus(session({ lastSeenAt: iso(-SEEN_WITHIN_MS) }), T)).toBe('offline')
    expect(liveStatus(session({ lastSeenAt: iso(-SEEN_WITHIN_MS + 1000) }), T)).toBe('active')
  })

  it('moves on between two refreshes: seen 30 s ago is active, 2 minutes later it is offline', () => {
    const s = session({ lastSeenAt: iso(-30_000), lastActiveAt: iso(-30_000) })
    expect(liveStatus(s, T)).toBe('active')
    expect(liveStatus(s, T + 120_000)).toBe('offline')
  })

  it('ended and expired sessions never come back', () => {
    expect(liveStatus(session({ status: 'terminated', endedAt: iso(-1000), endReason: 'logout' }), T)).toBe('terminated')
    expect(liveStatus(session({ status: 'expired' }), T)).toBe('expired')
    expect(liveStatus(session({ status: 'terminated', endedAt: iso(-1000), endReason: 'expired' }), T)).toBe('expired')
    expect(liveStatus(session({ expiresAt: iso(-1) }), T)).toBe('expired')
  })

  it('treats a time slightly in the future (small clock difference between servers) as recent', () => {
    expect(liveStatus(session({ lastSeenAt: iso(2000), lastActiveAt: iso(2000) }), T)).toBe('active')
  })

  it('knows which sessions are over', () => {
    expect(isEnded(session())).toBe(false)
    expect(isEnded(session({ endedAt: iso(-1) }))).toBe(true)
    expect(isEnded(session({ status: 'expired' }))).toBe(true)
  })
})

describe('wording', () => {
  it('shows a label and an icon for every status, so colour is never the only signal', () => {
    const seen = new Set<string>()
    for (const status of ['active', 'idle', 'offline', 'terminated', 'expired'] as const) {
      const info = statusInfo(status)
      expect(info.label.length).toBeGreaterThan(0)
      expect(info.icon).toMatch(/^i-lucide-/)
      seen.add(info.icon)
    }
    expect(seen.size).toBe(5)
    expect(statusInfo('active').label).toBe('Active now')
    expect(statusInfo('terminated').label).toBe('Signed out')
  })

  it('says how long a session has been idle or offline in plain words', () => {
    const s = session({ lastSeenAt: iso(-3 * 3_600_000), lastActiveAt: iso(-12 * 60_000) })
    expect(statusText(s, 'active', T)).toBe('Active now')
    expect(statusText(s, 'idle', T)).toBe('Idle for 12 minutes')
    expect(statusText(s, 'offline', T)).toBe('Offline for 3 hours')
    expect(statusText(s, 'terminated', T)).toBe('Signed out')
    expect(statusText(s, 'expired', T)).toBe('Expired')
  })

  it('writes durations without numbers pretending to be exact', () => {
    expect(durationWords(5_000)).toBe('a few seconds')
    expect(durationWords(60_000)).toBe('1 minute')
    expect(durationWords(61 * 60_000)).toBe('1 hour')
    expect(durationWords(49 * 3_600_000)).toBe('2 days')
    expect(durationWords(-5000)).toBe('a few seconds')
  })

  it('explains why a session ended in words, for the person and for an administrator', () => {
    expect(endReasonText('revoked_by_user')).toBe('You signed it out')
    expect(endReasonText('revoked_by_user', 'admin')).toBe('The person signed it out')
    expect(endReasonText('revoked_by_admin')).toBe('An administrator signed it out')
    expect(endReasonText('password_changed')).toContain('password')
    expect(endReasonText('suspended')).toContain('suspended')
    expect(endReasonText('refresh_reuse')).toContain('safety')
    expect(endReasonText(null)).toBe('Signed out')
    for (const reason of ['logout', 'revoked_by_user', 'revoked_by_admin', 'expired', 'password_changed', 'mfa_reset', 'refresh_reuse', 'suspended'] as const) {
      for (const audience of ['self', 'admin'] as const) {
        expect(endReasonText(reason, audience)).not.toMatch(/_|revoked|refresh|mfa/i)
      }
    }
  })

  it('says how the person signed in', () => {
    expect(signInText({ authMethod: 'password', mfaMethod: 'sms' })).toBe('Signed in with a password and a text message')
    expect(signInText({ authMethod: 'google', mfaMethod: null })).toBe('Signed in with Google')
    expect(signInText({ authMethod: 'sso', mfaMethod: 'totp' })).toBe('Signed in with single sign-on and an authenticator app')
    expect(signInText({ authMethod: 'password', mfaMethod: 'inapp' })).toBe('Signed in with a password and the in-app authenticator')
    expect(signInText({ authMethod: 'password', mfaMethod: 'approve' })).toBe('Signed in with a password and an approval on another device')
    expect(signInText({ authMethod: 'password', mfaMethod: 'backup' })).toContain('a backup code')
    expect(signInText({ authMethod: 'mystery', mfaMethod: 'email' })).toBe('Signed in with your account and an email code')
  })

  it('picks an icon per kind of device and names unknown ones', () => {
    expect(deviceIcon('mobile')).toBe('i-lucide-smartphone')
    expect(deviceIcon('tablet')).toBe('i-lucide-tablet')
    expect(deviceIcon('desktop')).toBe('i-lucide-monitor')
    expect(deviceIcon('other')).toBe('i-lucide-globe')
    expect(deviceTitle({ label: '', browser: 'Firefox', os: 'Linux' })).toBe('Firefox on Linux')
    expect(deviceTitle({ label: '', browser: '', os: '' })).toBe('Unknown device')
  })

  it('shows the approximate place, or says it is unknown', () => {
    expect(locationText(session())).toBe('Manila, Metro Manila, Philippines')
    expect(locationText({ location: { country: null, countryName: null, region: null, city: null, label: 'Local network' } })).toBe('Local network')
    expect(locationText({ location: null })).toBe('Location unknown')
  })

  it('never shows a time in the future', () => {
    expect(ago(iso(60_000), T)).toBe('Just now')
    expect(ago(null, T)).toBe('')
    expect(ago(iso(-5 * 60_000), T)).toBe('5 minutes ago')
  })
})

describe('lists', () => {
  it('puts the current session first and keeps the rest in order', () => {
    const a = session({ id: 'a' })
    const b = session({ id: 'b', current: true })
    const c = session({ id: 'c' })
    expect(currentFirst([a, b, c]).map(s => s.id)).toEqual(['b', 'a', 'c'])
  })

  it('merges pages without repeating a session', () => {
    const merged = mergePages([{ id: 'a' }, { id: 'b' }], [{ id: 'b' }, { id: 'c' }])
    expect(merged.map(s => s.id)).toEqual(['a', 'b', 'c'])
  })
})

describe('sessions of single sign-on apps', () => {
  const app = (patch: Partial<NonNullable<Session['app']>> = {}) => ({ clientId: 'c1', name: 'Billing', serverSide: false, removed: false, ...patch })

  it('reads "Signed in to <app>" with an app icon, and keeps the device title for an ordinary session', () => {
    expect(sessionTitle(session({ app: app() }))).toBe('Signed in to Billing')
    expect(sessionIcon(session({ app: app() }))).toBe('i-lucide-app-window')
    expect(sessionTitle(session())).toBe('Chrome on Windows')
    expect(sessionIcon(session())).toBe('i-lucide-monitor')
  })

  it('shows an app that was removed by the API\'s own words', () => {
    expect(sessionTitle(session({ app: app({ name: 'An app that was removed', removed: true, serverSide: true }) }))).toBe('An app that was removed')
  })

  it('hides the browser, system and place of a server-side app, and keeps them for a public app', () => {
    expect(showsDeviceDetails(session({ app: app({ serverSide: true }) }))).toBe(false)
    expect(showsDeviceDetails(session({ app: app({ serverSide: false }) }))).toBe(true)
    expect(showsDeviceDetails(session())).toBe(true)
  })

  it('explains what an app session is instead of a sign-in method', () => {
    expect(appAccessText(session())).toBeNull()
    expect(appAccessText(session({ app: app() }))).toContain('can use your account')
    expect(appAccessText(session({ app: app({ removed: true }) }))).toContain('removed')
  })
})
