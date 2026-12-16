import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { defineComponent, h } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { UApp } from '#components'
import { RpcError } from '~/utils/rpc-error'
import InAppAuthenticator from '~/components/InAppAuthenticator.vue'
import Methods from '~/components/security/Methods.vue'
import PageShell from '~/components/PageShell.vue'
import type { MfaMethod, SecuritySettings } from '#shared/types/identity-spec'

/** Tooltips need the provider that UApp gives the real app. */
const inApp = (child: object, props: object = {}) => defineComponent({ render: () => h(UApp, null, { default: () => h(child, props) }) })

const { call, features } = vi.hoisted(() => ({ call: vi.fn(), features: { inapp: true } }))
mockNuxtImport('useRpc', () => () => ({ call }))
mockNuxtImport('useSystemStatus', () => () => ({ enabled: (key: string) => key !== 'mfa.inapp' || features.inapp }))

const ORG: MfaMethod[] = ['approve', 'inapp', 'totp', 'email', 'sms', 'passkey', 'backup']

function settings(inapp: { enabled: boolean, available: boolean }): SecuritySettings {
  return {
    preferences: { login: ['totp'], sensitive: ['totp'] },
    ownOrder: { login: false, sensitive: false },
    available: { sms: false, email: true, totp: false, backup: false, approve: true, passkey: false, inapp: inapp.enabled },
    enrolled: { sms: false, email: false, totp: false, backup: false, approve: true, passkey: false, inapp: inapp.enabled },
    allowed: { login: ORG, sensitive: ORG },
    inappAuthenticator: inapp
  } as SecuritySettings
}

beforeEach(() => {
  call.mockReset()
  features.inapp = true
  useState('inapp-authenticator').value = { enabled: false, available: false, owner: null }
})

describe('the shield icon in the page header', () => {
  const shell = () => mountSuspended(inApp(PageShell, { id: 'x', title: 'X' }), { global: { stubs: { NotificationBell: true, ConnectionBanner: true, StatusBanner: true } } })

  it('is hidden while the feature is off', async () => {
    call.mockResolvedValue({ inappAuthenticator: { enabled: false, available: true } })
    const wrapper = await shell()
    await flushPromises()
    expect(wrapper.find('button[aria-label="Authenticator"]').exists()).toBe(false)
  })

  it('is shown beside the bell when the person turned it on and it is allowed', async () => {
    call.mockResolvedValue({ inappAuthenticator: { enabled: true, available: true } })
    const wrapper = await shell()
    await flushPromises()
    expect(wrapper.find('button[aria-label="Authenticator"]').exists()).toBe(true)
  })

  it('is hidden when the organization or the feature switch no longer allows it, or the settings cannot be read', async () => {
    call.mockResolvedValue({ inappAuthenticator: { enabled: true, available: false } })
    expect((await shell()).find('button[aria-label="Authenticator"]').exists()).toBe(false)
    useState('inapp-authenticator').value = { enabled: false, available: false, owner: null }
    call.mockRejectedValue(new Error('down'))
    expect((await shell()).find('button[aria-label="Authenticator"]').exists()).toBe(false)
  })
})

describe('the code popover', () => {
  const opened: Array<{ unmount: () => void }> = []
  const mountPopover = async () => {
    const wrapper = await mountSuspended(inApp(InAppAuthenticator), { attachTo: document.body })
    opened.push(wrapper)
    return wrapper
  }
  afterEach(() => {
    vi.useRealTimers()
    for (const wrapper of opened.splice(0)) wrapper.unmount()
  })

  const popover = () => document.body.querySelector('[data-testid="inapp-popover"]')

  it('fetches the code only while it is open and clears it on close', async () => {
    call.mockResolvedValue({ code: '123456', expiresInSeconds: 20, periodSeconds: 30 })
    const wrapper = await mountPopover()
    await flushPromises()
    expect(call).not.toHaveBeenCalled()

    await wrapper.find('button[aria-label="Authenticator"]').trigger('click')
    await flushPromises()
    expect(call).toHaveBeenCalledTimes(1)
    expect(call).toHaveBeenCalledWith('auth.inappCode')
    const text = popover()!.textContent!
    expect(text).toContain('Your verification code')
    expect(text).toContain('123 456')
    expect(text).toContain('Type it wherever you are asked to confirm it is you: a sign-in or an important change on another device or browser, or an app connected to your account. Never share it.')
    expect(popover()!.querySelector('[data-testid="inapp-code"] [aria-hidden="true"]')!.textContent).toBe('123 456')

    await wrapper.find('button[aria-label="Authenticator"]').trigger('click')
    await flushPromises()
    expect(document.body.textContent).not.toContain('123 456')
  })

  it('asks for the next code when this one runs out', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    call.mockResolvedValueOnce({ code: '111111', expiresInSeconds: 3, periodSeconds: 30 }).mockResolvedValueOnce({ code: '222222', expiresInSeconds: 30, periodSeconds: 30 })
    const wrapper = await mountPopover()
    await wrapper.find('button[aria-label="Authenticator"]').trigger('click')
    await flushPromises()
    expect(popover()!.textContent).toContain('111 111')
    expect(popover()!.textContent).toContain('Changes in 3s')
    await vi.advanceTimersByTimeAsync(3100)
    await flushPromises()
    expect(call).toHaveBeenCalledTimes(2)
    expect(popover()!.textContent).toContain('222 222')
  })

  it('says why there is no code, and offers another try', async () => {
    call.mockRejectedValueOnce(new RpcError(403, 'Not allowed', { errorCode: 'inapp_not_allowed' }))
    const wrapper = await mountPopover()
    await wrapper.find('button[aria-label="Authenticator"]').trigger('click')
    await flushPromises()
    expect(popover()!.textContent).toContain('This device cannot show a code yet')
    expect(popover()!.textContent).not.toMatch(/\d{3} \d{3}/)
    expect([...popover()!.querySelectorAll('button')].some(button => button.textContent?.includes('Try again'))).toBe(true)
  })

  it('does not announce every second', async () => {
    call.mockResolvedValue({ code: '123456', expiresInSeconds: 20, periodSeconds: 30 })
    const wrapper = await mountPopover()
    await wrapper.find('button[aria-label="Authenticator"]').trigger('click')
    await flushPromises()
    expect(popover()!.querySelector('[aria-live]')).toBeNull()
    expect(popover()!.querySelector('[data-testid="inapp-left"]')!.parentElement!.getAttribute('aria-hidden')).toBe('true')
    expect(popover()!.querySelector('.sr-only')!.textContent).toContain('1 2 3, 4 5 6')
  })
})

describe('the switch in the Authenticator app card', () => {
  const mountIt = (value: SecuritySettings) => mountSuspended(Methods, { props: { settings: value, mfa: null }, global: { stubs: { SecurityPasskeys: true } } })
  const toggle = (wrapper: Awaited<ReturnType<typeof mountIt>>) => wrapper.find('[data-testid="inapp-card"] button[role="switch"]')

  it('sits in the first card, with a plain line', async () => {
    const wrapper = await mountIt(settings({ enabled: false, available: true }))
    const first = wrapper.findAll('section, div').find(node => node.text().startsWith('Authenticator app'))!
    expect(first.find('[data-testid="inapp-card"]').exists()).toBe(true)
    expect(first.text()).toContain('Shows a code next to the notification bell. Use it whenever another device, another browser or a connected app asks you to confirm it is you, not only to sign in.')
    expect(toggle(wrapper).attributes('aria-checked')).toBe('false')
  })

  it('turns on through the verification step and shows the icon at once', async () => {
    call.mockResolvedValue({ enabled: true })
    const wrapper = await mountIt(settings({ enabled: false, available: true }))
    await toggle(wrapper).trigger('click')
    await flushPromises()
    expect(call).toHaveBeenCalledWith('auth.inappEnable')
    expect(useState<{ enabled: boolean }>('inapp-authenticator').value.enabled).toBe(true)
    expect(wrapper.emitted('changed')).toBeTruthy()
  })

  it('stays off when the verification is cancelled', async () => {
    call.mockRejectedValue(new StepUpCancelled())
    const wrapper = await mountIt(settings({ enabled: false, available: true }))
    await toggle(wrapper).trigger('click')
    await flushPromises()
    expect(toggle(wrapper).attributes('aria-checked')).toBe('false')
    expect(useState<{ enabled: boolean }>('inapp-authenticator').value.enabled).toBe(false)
    expect(wrapper.emitted('changed')).toBeFalsy()
  })

  it('turns off without a check and hides the icon at once', async () => {
    call.mockResolvedValue({ enabled: false })
    const wrapper = await mountIt(settings({ enabled: true, available: true }))
    expect(toggle(wrapper).attributes('aria-checked')).toBe('true')
    await toggle(wrapper).trigger('click')
    await flushPromises()
    expect(call).toHaveBeenCalledWith('auth.inappDisable')
    expect(useState<{ enabled: boolean }>('inapp-authenticator').value.enabled).toBe(false)
  })

  it('is disabled with a reason when the organization or the feature switch does not allow it', async () => {
    const org = await mountIt(settings({ enabled: false, available: false }))
    expect(toggle(org).attributes('disabled')).toBeDefined()
    expect(org.find('[data-testid="inapp-reason"]').text()).toBe('Your organization does not use this method.')
    features.inapp = false
    const off = await mountIt(settings({ enabled: false, available: false }))
    expect(off.find('[data-testid="inapp-reason"]').text()).toBe('It is switched off for now.')
  })

  it('still lets a person turn it off when it is no longer allowed', async () => {
    const wrapper = await mountIt(settings({ enabled: true, available: false }))
    expect(toggle(wrapper).attributes('disabled')).toBeUndefined()
  })
})

describe('the in-app authenticator when verifying', () => {
  it('says that the authenticator app box takes the code of the app too, only when there is one', async () => {
    const MfaVerifier = (await import('~/components/MfaVerifier.vue')).default
    const both = await mountSuspended(MfaVerifier, { props: { methods: [{ type: 'totp', inApp: true }], kind: 'login' } })
    expect(both.text()).toContain('A 6-digit code from your authenticator app, or the code beside the bell')
    const alone = await mountSuspended(MfaVerifier, { props: { methods: [{ type: 'totp' }], kind: 'login' } })
    expect(alone.text()).not.toContain('or the code beside the bell')
  })

  it('is listed as a method with its hint, and a code is typed like any other', async () => {
    const MfaVerifier = (await import('~/components/MfaVerifier.vue')).default
    for (const kind of ['login', 'step_up'] as const) {
      const wrapper = await mountSuspended(MfaVerifier, { props: { methods: [{ type: 'inapp' }, { type: 'email' }], kind } })
      await flushPromises()
      expect(wrapper.text()).toContain('Authenticator')
      expect(wrapper.text()).toContain('The code shown in the app on another device where you are signed in')
      expect(wrapper.text()).toContain(kind === 'step_up' ? 'does not work here' : 'Email')
      expect(wrapper.find('input').exists()).toBe(true)
    }
  })
})
