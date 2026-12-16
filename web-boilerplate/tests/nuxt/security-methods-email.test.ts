import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import Methods from '~/components/security/Methods.vue'
import type { MfaMethod, SecuritySettings } from '#shared/types/identity-spec'

const { call } = vi.hoisted(() => ({ call: vi.fn() }))
mockNuxtImport('useRpc', () => () => ({ call }))
mockNuxtImport('useSystemStatus', () => () => ({ enabled: () => true }))

const ORG: MfaMethod[] = ['approve', 'totp', 'email', 'sms', 'passkey', 'backup']

function settings(over: Partial<SecuritySettings> = {}): SecuritySettings {
  return {
    preferences: { login: ['totp'], sensitive: ['totp'] },
    ownOrder: { login: true, sensitive: true },
    available: { sms: false, email: true, totp: false, backup: false, approve: false, passkey: false, inapp: false },
    enrolled: { sms: false, email: false, totp: false, backup: false, approve: false, passkey: false, inapp: false },
    allowed: { login: ORG, sensitive: ORG },
    ...over
  } as SecuritySettings
}

const mountIt = (value: SecuritySettings) => mountSuspended(Methods, { props: { settings: value, mfa: null }, global: { stubs: { SecurityPasskeys: true } } })
const emailCard = (wrapper: Awaited<ReturnType<typeof mountIt>>) => wrapper.findAll('section, div').find(node => node.text().startsWith('Email'))!.text()

describe('email card in sign-in methods', () => {
  beforeEach(() => {
    call.mockReset()
    call.mockResolvedValue({})
  })

  it('says "Used for codes" when email is in the order that is offered, even if the person set nothing up', async () => {
    const wrapper = await mountIt(settings({ preferences: { login: ['email', 'totp'], sensitive: ['email'] } }))
    const text = emailCard(wrapper)
    expect(text).toContain('Used for codes')
    expect(text).not.toContain('Not used for codes')
    expect(wrapper.findAll('button').some(button => button.text() === 'Use email codes')).toBe(false)
  })

  it('offers a button when the organization allows email and the own order leaves it out', async () => {
    const wrapper = await mountIt(settings())
    expect(emailCard(wrapper)).toContain('Not used for codes')
    const button = wrapper.findAll('button').find(item => item.text() === 'Use email codes')!
    await button.trigger('click')
    expect(call).toHaveBeenCalledWith('auth.securitySettingsUpdate', { preferences: { login: ['totp', 'email'], sensitive: ['totp', 'email'] } })
  })

  it('shows no button when the organization does not allow email', async () => {
    const wrapper = await mountIt(settings({ allowed: { login: ['totp'], sensitive: ['totp'] } }))
    expect(emailCard(wrapper)).toContain('Not used for codes')
    expect(wrapper.findAll('button').some(button => button.text() === 'Use email codes')).toBe(false)
  })
})
