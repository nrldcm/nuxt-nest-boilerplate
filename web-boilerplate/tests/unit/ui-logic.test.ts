import { describe, expect, it } from 'vitest'
import { hasSignInAlternatives, activityKey, featureEnabled, featureMessage, maintenanceGate, visibleBanners } from '../../app/utils/maintenance'
import { METHOD_LABELS, moveItem, normalizeOrder, remainingMethods, sameOrder } from '../../app/utils/mfa-order'
import { classifyMfaError } from '../../app/utils/mfa-errors'
import { RpcError } from '../../app/utils/rpc-error'
import { countdown, dayGroup, relativeTime } from '../../app/utils/relative-time'
import { badgeLabel } from '../../app/utils/notification-meta'
import { featureUpdates, fromLocalInput, toLocalInput } from '../../app/utils/feature-catalog'
import { passwordIssues, passwordRules, scorePassword } from '../../shared/validation/password'
import { opSchemas } from '../../shared/rpc/contract'

describe('maintenance gate', () => {
  const base = { active: true, loggedIn: false, blockedByApi: false }

  it('does nothing when maintenance is off', () => {
    expect(maintenanceGate({ ...base, active: false, path: '/' })).toBe('none')
  })

  it('shows the full page to signed-out visitors, but keeps sign-in reachable with a notice', () => {
    expect(maintenanceGate({ ...base, path: '/users' })).toBe('page')
    expect(maintenanceGate({ ...base, path: '/signup' })).toBe('page')
    expect(maintenanceGate({ ...base, path: '/login' })).toBe('notice')
    expect(maintenanceGate({ ...base, path: '/oauth-result' })).toBe('notice')
  })

  it('lets allowed roles through, and blocks people the API refuses', () => {
    expect(maintenanceGate({ ...base, loggedIn: true, path: '/' })).toBe('none')
    expect(maintenanceGate({ ...base, loggedIn: true, blockedByApi: true, path: '/' })).toBe('page')
  })

  it('blocks as soon as the API says maintenance, even if the status poll has not caught up', () => {
    expect(maintenanceGate({ active: false, loggedIn: true, blockedByApi: true, path: '/' })).toBe('page')
  })
})

describe('feature switches', () => {
  const status = { features: { 'auth.signup': { enabled: false as const, message: 'Closed for now', until: null } } }

  it('treats features missing from the list as enabled', () => {
    expect(featureEnabled(status, 'auth.password-reset')).toBe(true)
    expect(featureEnabled(null, 'auth.signup')).toBe(true)
    expect(featureEnabled(status, 'auth.signup')).toBe(false)
  })

  it('returns the message only for disabled features', () => {
    expect(featureMessage(status, 'auth.signup')).toBe('Closed for now')
    expect(featureMessage(status, 'mfa.sms')).toBeNull()
  })
})

describe('status banner', () => {
  const now = Date.parse('2026-12-14T12:00:00Z')
  const hours = (n: number) => new Date(now + n * 3_600_000).toISOString()
  const activity = (startsAt: string, extra = {}) => ({ id: 'a1', title: 'Planned update', message: 'Save your work.', startsAt, endsAt: null, impact: 'slow' as const, ...extra })

  it('shows upcoming items, soonest first', () => {
    const banners = visibleBanners([activity(hours(30), { id: 'b' }), activity(hours(5), { id: 'a' })], {}, now)
    expect(banners.map(b => b.key)).toEqual(['a', 'b'])
    expect(banners[0]!.kind).toBe('upcoming')
  })

  it('stays hidden once dismissed, but returns inside the last hour', () => {
    expect(visibleBanners([activity(hours(5))], { a1: now }, now)).toHaveLength(0)
    const soon = visibleBanners([activity(new Date(now + 20 * 60_000).toISOString())], { a1: now }, now)
    expect(soon).toHaveLength(1)
    expect(soon[0]!.kind).toBe('countdown')
  })

  it('switches to an in-progress line during the activity and hides it after the end', () => {
    const during = visibleBanners([activity(hours(-1), { endsAt: hours(1) })], {}, now)
    expect(during[0]!.kind).toBe('progress')
    expect(visibleBanners([activity(hours(-3), { endsAt: hours(-1) })], {}, now)).toHaveLength(0)
  })

  it('has a stable key for activities without an id', () => {
    expect(activityKey({ title: 'T', message: 'm', startsAt: 'x', endsAt: null, impact: 'none' })).toBe('T@x')
  })
})

describe('method order', () => {
  const enrolled = { sms: true, email: true, totp: false, backup: true }

  it('keeps only allowed, enrolled and unique methods, in the saved order', () => {
    expect(normalizeOrder(['totp', 'email', 'sms', 'email', 'backup'], ['sms', 'email', 'totp'], enrolled)).toEqual(['email', 'sms'])
  })

  it('lists what can still be added', () => {
    expect(remainingMethods(['email'], ['sms', 'email', 'backup'], enrolled)).toEqual(['sms', 'backup'])
  })

  it('moves items and ignores impossible moves', () => {
    expect(moveItem(['a', 'b', 'c'], 0, 2)).toEqual(['b', 'c', 'a'])
    expect(moveItem(['a', 'b', 'c'], 2, 0)).toEqual(['c', 'a', 'b'])
    expect(moveItem(['a', 'b'], 0, 5)).toEqual(['a', 'b'])
    expect(sameOrder(['a', 'b'], ['a', 'b'])).toBe(true)
    expect(sameOrder(['a', 'b'], ['b', 'a'])).toBe(false)
  })

  it('names SMS "SMS"', () => {
    expect(METHOD_LABELS.sms).toBe('SMS')
  })
})

describe('MFA error wording', () => {
  const err = (status: number, errorCode?: string, details?: Record<string, unknown>) => new RpcError(status, 'raw message', { errorCode, details })

  it('classifies the documented codes', () => {
    expect(classifyMfaError(err(401, 'mfa_invalid')).kind).toBe('invalid')
    expect(classifyMfaError(err(400, 'otp_expired')).kind).toBe('expired')
    expect(classifyMfaError(err(429, 'otp_cooldown', { retryAfter: 42 }))).toMatchObject({ kind: 'cooldown', retryAfter: 42 })
    expect(classifyMfaError(err(503, 'feature_disabled')).kind).toBe('unavailable')
    expect(classifyMfaError(err(400, 'mfa_method_unavailable')).kind).toBe('unavailable')
    expect(classifyMfaError(err(401, 'mfa_session_expired')).kind).toBe('session')
  })

  it('reports a lockout with the wait time', () => {
    const result = classifyMfaError(err(429, 'rate_limited', { retryAfter: 300 }))
    expect(result).toMatchObject({ kind: 'locked', retryAfter: 300 })
    expect(result.message).toContain('5 minutes')
  })
})

describe('time helpers', () => {
  const now = Date.parse('2026-12-14T12:00:00Z')

  it('writes relative times in plain words', () => {
    expect(relativeTime('2026-12-14T11:59:50Z', now)).toBe('Just now')
    expect(relativeTime('2026-12-14T11:30:00Z', now)).toBe('30 minutes ago')
    expect(relativeTime('2026-12-14T09:00:00Z', now)).toBe('3 hours ago')
    expect(relativeTime('2026-12-13T12:00:00Z', now)).toBe('yesterday')
    expect(relativeTime(null, now)).toBe('')
  })

  it('groups by day', () => {
    const local = (days: number) => new Date(new Date(now).setHours(12, 0, 0, 0) - days * 86_400_000).toISOString()
    expect(dayGroup(local(0), now)).toBe('Today')
    expect(dayGroup(local(1), now)).toBe('Yesterday')
    expect(dayGroup(local(4), now)).toBe('This week')
    expect(dayGroup(local(20), now)).toBe('Older')
  })

  it('counts down in short units', () => {
    expect(countdown(now + 12 * 60_000, now)).toBe('12 min')
    expect(countdown(now + 90 * 60_000, now)).toBe('1 h 30 min')
    expect(countdown(now - 1, now)).toBe('now')
  })

  it('caps the badge at 99+', () => {
    expect(badgeLabel(7)).toBe('7')
    expect(badgeLabel(99)).toBe('99')
    expect(badgeLabel(100)).toBe('99+')
    expect(badgeLabel(-1)).toBe('0')
  })
})

describe('password policy mirror', () => {
  it('agrees with the API rules', () => {
    expect(passwordIssues('Sup3r-Secret-Passw0rd!')).toEqual([])
    expect(passwordIssues('short')).toContain('must be at least 12 characters')
    expect(passwordIssues('alllowercaseletters')).toEqual(['must contain an upper-case letter, a digit, a symbol'])
    expect(passwordIssues('Aaaaa-bbbb-1234')).toEqual(['must not repeat a character 4 times in a row'].filter(() => /(.)\1{3,}/.test('Aaaaa-bbbb-1234')))
    expect(passwordIssues('Abcdddd-efgh-12')).toContain('must not repeat a character 4 times in a row')
    expect(passwordIssues('A1-' + 'x'.repeat(130))).toContain('must be at most 128 characters')
  })

  it('shows each rule as met or not', () => {
    const rules = Object.fromEntries(passwordRules('abcDEF123').map(rule => [rule.id, rule.met]))
    expect(rules).toMatchObject({ length: false, lower: true, upper: true, digit: true, symbol: false, repeat: true })
    expect(passwordRules('').every(rule => !rule.met)).toBe(true)
  })

  it('scores from empty to strong and caps passwords that echo personal details', () => {
    expect(scorePassword('')).toMatchObject({ score: 0, valid: false })
    expect(scorePassword('abc').score).toBeLessThanOrEqual(1)
    expect(scorePassword('Sup3r-Secret-Passw0rd!').valid).toBe(true)
    expect(scorePassword('Correct-Horse-Battery-Staple-9!').score).toBe(4)
    const echoed = scorePassword('Norella-Secret-1234!', ['norella'])
    expect(echoed.score).toBeLessThanOrEqual(1)
    expect(echoed.valid).toBe(false)
  })

  it('is enforced by the op schemas for sign-up and reset', () => {
    const base = { email: 'a@b.co', firstName: 'A', lastName: 'B' }
    expect(opSchemas['auth.signup'].safeParse({ ...base, password: 'weak' }).success).toBe(false)
    expect(opSchemas['auth.signup'].safeParse({ ...base, password: 'Sup3r-Secret-Passw0rd!' }).success).toBe(true)
    expect(opSchemas['auth.resetPassword'].safeParse({ token: 'A'.repeat(30), newPassword: 'weak' }).success).toBe(false)
  })
})

describe('feature switch drafts', () => {
  it('sends only what changed', () => {
    const current = { 'auth.signup': { enabled: true }, 'mfa.sms': { enabled: false, message: 'Down', until: null } }
    const draft = {
      'auth.signup': { enabled: false, message: 'Closed', until: '' },
      'mfa.sms': { enabled: false, message: 'Down', until: '' },
      'auth.recovery': { enabled: true, message: '', until: '' }
    }
    expect(featureUpdates(draft, current)).toEqual({ 'auth.signup': { enabled: false, message: 'Closed', until: null } })
  })

  it('round-trips local date inputs', () => {
    const iso = '2026-12-15T10:00:00.000Z'
    expect(fromLocalInput(toLocalInput(iso))).toBe(iso)
    expect(fromLocalInput('')).toBeNull()
    expect(toLocalInput(null)).toBe('')
  })
})

describe('operation inputs are strict', () => {
  it('rejects unknown keys and bad shapes on the new ops', () => {
    expect(opSchemas['auth.mfaVerify'].safeParse({ method: 'totp', code: 'abcdef' }).success).toBe(false)
    expect(opSchemas['auth.mfaVerify'].safeParse({ method: 'backup', code: 'ABCD-EFGH' }).success).toBe(true)
    expect(opSchemas['auth.mfaVerify'].safeParse({ method: 'totp', code: '123456', mfaToken: 'x' }).success).toBe(false)
    expect(opSchemas['auth.mfaChallenge'].safeParse({ method: 'totp' }).success).toBe(false)
    expect(opSchemas['auth.stepUpStart'].safeParse({ context: 'login' }).success).toBe(false)
    expect(opSchemas['notifications.bulk'].safeParse({ ids: [], action: 'read' }).success).toBe(false)
    expect(opSchemas['notifications.patch'].safeParse({ id: '0b1c2d3e-0000-4000-8000-000000000000' }).success).toBe(false)
    expect(opSchemas['settings.update'].safeParse({ features: { 'not a key': { enabled: false } } }).success).toBe(false)
    expect(opSchemas['auth.phoneStart'].safeParse({ phone: '09171234567' }).success).toBe(false)
    expect(opSchemas['users.approve'].safeParse({ id: '0b1c2d3e-0000-4000-8000-000000000000', roleIds: [] }).success).toBe(false)
  })
})

describe('hasSignInAlternatives', () => {
  it('shows the "or" line when sign-up or a social button follows the form', () => {
    expect(hasSignInAlternatives(true, [])).toBe(true)
    expect(hasSignInAlternatives(false, ['google'])).toBe(true)
    expect(hasSignInAlternatives(false, [])).toBe(false)
    expect(hasSignInAlternatives(false, undefined)).toBe(false)
  })
})
