import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DOMWrapper } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import Order from '~/components/security/Order.vue'
import type { MfaMethod, SecuritySettings } from '#shared/types/identity-spec'

const { call } = vi.hoisted(() => ({ call: vi.fn() }))
mockNuxtImport('useRpc', () => () => ({ call }))

const ORG: MfaMethod[] = ['approve', 'totp', 'email', 'sms', 'passkey', 'backup']

function settings(over: Partial<SecuritySettings> = {}): SecuritySettings {
  return {
    preferences: { login: ['approve', 'totp', 'email', 'sms', 'backup'], sensitive: ['sms', 'totp'] },
    ownOrder: { login: false, sensitive: true },
    available: { sms: true, email: true, totp: true, backup: true, approve: true, passkey: false, inapp: false },
    enrolled: { sms: true, email: false, totp: true, backup: true, approve: true, passkey: false, inapp: false },
    allowed: { login: ORG, sensitive: ORG },
    ...over
  } as SecuritySettings
}

const shown = (wrapper: Awaited<ReturnType<typeof mountSuspended>>, index: number) => wrapper.findAll('fieldset')[index]!.findAll('[data-method]').map((item: DOMWrapper<Element>) => item.attributes('data-method'))

describe('personal method order', () => {
  beforeEach(() => {
    call.mockReset()
    call.mockResolvedValue({})
  })

  it('says when it follows the organization, and what is not set up yet', async () => {
    const wrapper = await mountSuspended(Order, { props: { settings: settings() } })
    expect(wrapper.find('[data-testid="follows-login"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="follow-login"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="follow-sensitive"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="not-set-up"]').text()).toContain('Passkey')
  })

  it('goes back to the organization order in one click and saves only that list', async () => {
    const wrapper = await mountSuspended(Order, { props: { settings: settings() } })
    await wrapper.find('[data-testid="follow-sensitive"]').trigger('click')
    expect(shown(wrapper, 1)).toEqual(['approve', 'totp', 'email', 'sms', 'backup'])
    await wrapper.find('form').trigger('submit')
    expect(call).toHaveBeenCalledWith('auth.securitySettingsUpdate', { preferences: { sensitive: [] } })
  })

  it('treats an emptied list as following the organization', async () => {
    const wrapper = await mountSuspended(Order, { props: { settings: settings() } })
    for (let i = 0; i < 2; i++) await wrapper.findAll('fieldset')[1]!.find('[aria-label^="Remove"]').trigger('click')
    expect(wrapper.findAll('fieldset')[1]!.text()).toContain('your organization\'s order is used')
    await wrapper.find('form').trigger('submit')
    expect(call).toHaveBeenCalledWith('auth.securitySettingsUpdate', { preferences: { sensitive: [] } })
  })

  it('saves an own order without touching the other list', async () => {
    const wrapper = await mountSuspended(Order, { props: { settings: settings() } })
    await wrapper.findAll('fieldset')[0]!.find('[aria-label="Remove SMS"]').trigger('click')
    await wrapper.find('form').trigger('submit')
    expect(call).toHaveBeenCalledWith('auth.securitySettingsUpdate', { preferences: { login: ['approve', 'totp', 'email', 'backup'] } })
  })

  it('lists both authenticators as one, and saves both', async () => {
    const both = settings({
      preferences: { login: ['approve', 'inapp', 'totp', 'sms'], sensitive: ['totp', 'inapp'] },
      ownOrder: { login: true, sensitive: true },
      available: { sms: true, email: true, totp: true, backup: true, approve: true, passkey: false, inapp: true },
      allowed: { login: [...ORG, 'inapp'], sensitive: ORG }
    } as Partial<SecuritySettings>)
    const wrapper = await mountSuspended(Order, { props: { settings: both } })
    expect(shown(wrapper, 0)).toEqual(['approve', 'totp', 'sms'])
    expect(shown(wrapper, 1)).toEqual(['totp'])
    expect(wrapper.text()).not.toContain('In-app authenticator')
    await wrapper.findAll('fieldset')[0]!.find('[aria-label="Remove SMS"]').trigger('click')
    await wrapper.find('form').trigger('submit')
    expect(call).toHaveBeenCalledWith('auth.securitySettingsUpdate', { preferences: { login: ['approve', 'totp', 'inapp'] } })
  })
})
