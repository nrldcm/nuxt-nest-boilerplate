import { describe, expect, it } from 'vitest'
import { groupCode, remainingPercent, codeSecondsLeft, spokenCode } from '../../app/utils/inapp-code'
import { LISTED_METHODS, mergeAuthenticators, METHOD_HINTS, METHOD_ICONS, METHOD_LABELS, splitAuthenticators } from '../../app/utils/mfa-order'
import { FEATURE_CATALOG } from '../../app/utils/feature-catalog'
import { MFA_METHODS } from '../../shared/types/identity-spec'

describe('the in-app code on screen', () => {
  it('groups six digits as 3 + 3 and leaves anything else alone', () => {
    expect(groupCode('123456')).toBe('123 456')
    expect(groupCode('000012')).toBe('000 012')
    expect(groupCode('')).toBe('')
    expect(groupCode('12345')).toBe('12345')
  })

  it('is spoken digit by digit', () => {
    expect(spokenCode('123456')).toBe('1 2 3, 4 5 6')
  })

  it('counts whole seconds down and never goes below zero', () => {
    expect(codeSecondsLeft(30_000, 0)).toBe(30)
    expect(codeSecondsLeft(30_000, 29_001)).toBe(1)
    expect(codeSecondsLeft(30_000, 30_000)).toBe(0)
    expect(codeSecondsLeft(30_000, 45_000)).toBe(0)
  })

  it('fills the bar from the time left', () => {
    expect(remainingPercent(30, 30)).toBe(100)
    expect(remainingPercent(15, 30)).toBe(50)
    expect(remainingPercent(0, 30)).toBe(0)
    expect(remainingPercent(5, 0)).toBe(0)
    expect(remainingPercent(99, 30)).toBe(100)
  })
})

describe('the in-app authenticator as a method', () => {
  it('is known everywhere a method is listed', () => {
    expect(MFA_METHODS).toContain('inapp')
    expect(METHOD_LABELS.inapp).toBe(METHOD_LABELS.totp)
    expect(METHOD_HINTS.inapp).toBe('The code shown in the app on another device where you are signed in')
    expect(METHOD_ICONS.inapp).toBe('i-lucide-shield-ellipsis')
    expect(FEATURE_CATALOG['mfa.inapp']?.group).toBe('mfa')
  })

  it('is listed after approve, like on the API', () => {
    expect(MFA_METHODS.indexOf('inapp')).toBe(MFA_METHODS.indexOf('approve') + 2)
  })
})

describe('one authenticator in every list', () => {
  it('lists it once, where the first of the two was, and saves both', () => {
    expect(LISTED_METHODS).not.toContain('inapp')
    expect(mergeAuthenticators(['passkey', 'inapp', 'email', 'totp'])).toEqual(['passkey', 'totp', 'email'])
    expect(mergeAuthenticators(['inapp'])).toEqual(['totp'])
    expect(splitAuthenticators(['email', 'totp', 'sms'])).toEqual(['email', 'totp', 'inapp', 'sms'])
    expect(mergeAuthenticators(splitAuthenticators(['sms', 'totp']))).toEqual(['sms', 'totp'])
    expect(splitAuthenticators(['email'])).toEqual(['email'])
  })
})
