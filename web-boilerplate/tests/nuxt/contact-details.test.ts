import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import type { Me } from '#shared/types/api'
import ContactDetails from '~/components/security/ContactDetails.vue'

const call = vi.hoisted(() => vi.fn())

mockNuxtImport('useRpc', () => () => ({ call }))

describe('ContactDetails', () => {
  beforeEach(() => {
    call.mockReset()
    useState<Me | null>('me').value = { id: 'u1', email: 'current@example.com', firstName: 'A', lastName: 'B', emailVerified: true, phone: '+63•••••4567' } as Me
  })

  it('shows the current email and opens the change form', async () => {
    const wrapper = await mountSuspended(ContactDetails)
    expect(wrapper.text()).toContain('current@example.com')
    expect(wrapper.find('input[type="email"]').exists()).toBe(false)
    await wrapper.findAll('button').find(b => b.text().includes('Change email address'))!.trigger('click')
    expect(wrapper.find('input[type="email"]').exists()).toBe(true)
  })

  it('shows the verified badge and the masked phone', async () => {
    const wrapper = await mountSuspended(ContactDetails)
    expect(wrapper.text()).toContain('Verified')
    expect(wrapper.text()).not.toContain('Not verified')
    expect(wrapper.text()).toContain('+63•••••4567')
  })

  it('shows not verified and no phone number when unset', async () => {
    useState<Me | null>('me').value = { id: 'u1', email: 'current@example.com', firstName: 'A', lastName: 'B', emailVerified: false, phone: null } as Me
    const wrapper = await mountSuspended(ContactDetails)
    expect(wrapper.text()).toContain('Not verified')
    expect(wrapper.text()).toContain('No phone number')
  })

  it('shows the code input after a successful send', async () => {
    call.mockResolvedValue({ target: 'n***@example.com', resendAfterSeconds: 60, expiresInSeconds: 600 })
    const wrapper = await mountSuspended(ContactDetails)
    await wrapper.findAll('button').find(b => b.text().includes('Change email address'))!.trigger('click')
    await wrapper.find('input[type="email"]').setValue('new@example.com')
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(call).toHaveBeenCalledWith('auth.emailStart', { email: 'new@example.com' })
    expect(wrapper.text()).toContain('We are sending a code to n***@example.com')
    expect(wrapper.findAll('input')).toHaveLength(6)
    expect(wrapper.text()).toContain('Resend in 60s')
  })
})
