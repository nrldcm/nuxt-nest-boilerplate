import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import type { Passkey } from '#shared/types/identity-spec'
import { RpcError } from '~/utils/rpc-error'
import MfaVerifier from '~/components/MfaVerifier.vue'
import SecurityPasskeys from '~/components/security/Passkeys.vue'

const browser = vi.hoisted(() => ({
  supported: vi.fn(() => true),
  autofill: vi.fn(async () => false),
  register: vi.fn(),
  authenticate: vi.fn(),
  cancel: vi.fn()
}))
vi.mock('@simplewebauthn/browser', async (original) => {
  const real = await original<typeof import('@simplewebauthn/browser')>()
  return {
    ...real,
    browserSupportsWebAuthn: browser.supported,
    browserSupportsWebAuthnAutofill: browser.autofill,
    startRegistration: browser.register,
    startAuthentication: browser.authenticate,
    WebAuthnAbortService: { cancelCeremony: browser.cancel }
  }
})

const call = vi.hoisted(() => vi.fn())
const add = vi.hoisted(() => vi.fn())
mockNuxtImport('createRpcTransport', () => () => ({ call }))
mockNuxtImport('useToast', () => () => ({ add }))

const NOW = Date.now()
const laptop: Passkey = { id: '0b1c2d3e-0000-4000-8000-000000000001', name: 'Work laptop', createdAt: new Date(NOW - 3 * 86_400_000).toISOString(), lastUsedAt: new Date(NOW - 3_600_000).toISOString(), deviceType: 'multiDevice', backedUp: true, transports: ['internal'] }
const key: Passkey = { id: '0b1c2d3e-0000-4000-8000-000000000002', name: 'Yubikey', createdAt: new Date(NOW - 86_400_000).toISOString(), lastUsedAt: null, deviceType: 'singleDevice', backedUp: false, transports: ['usb'] }
const created = { options: { challenge: 'abc' } }
const answer = { id: 'cred', rawId: 'cred', type: 'public-key', response: {} }
const notAllowed = () => Object.assign(new Error('The operation either timed out or was not allowed.'), { name: 'NotAllowedError' })

let listed: Passkey[]

beforeEach(() => {
  call.mockReset()
  add.mockReset()
  browser.supported.mockReset().mockReturnValue(true)
  browser.register.mockReset()
  browser.authenticate.mockReset()
  useState('passkey-checked').value = false
  useState('passkey-supported').value = false
  useState('passkey-autofill').value = false
  document.body.innerHTML = ''
  listed = [laptop, key]
  call.mockImplementation(async (op: string) => {
    if (op === 'passkeys.list') return { items: listed }
    if (op === 'passkeys.registerOptions') return created
    if (op === 'passkeys.registerVerify') return { ...laptop, id: 'new', name: 'Phone' }
    return undefined
  })
})

const text = (wrapper: { text: () => string }) => wrapper.text().replace(/\s+/g, ' ')

describe('Profile: passkeys', () => {
  async function open() {
    const wrapper = await mountSuspended(SecurityPasskeys)
    await vi.waitFor(() => expect(wrapper.find('[data-testid="passkey-list"]').exists() || text(wrapper).includes('No passkeys yet')).toBe(true))
    await flushPromises()
    return wrapper
  }

  it('lists each passkey with when it was added and last used', async () => {
    const wrapper = await open()
    const body = text(wrapper)
    for (const part of ['Work laptop', 'Yubikey', 'Syncs between your devices', 'Stays on one device', 'Not used yet', 'Last used']) expect(body).toContain(part)
    expect(wrapper.findAll('[data-testid="passkey-list"] li')).toHaveLength(2)
    wrapper.unmount()
  })

  it('adds a passkey with a name, then shows it in plain words', async () => {
    browser.register.mockResolvedValue(answer)
    const wrapper = await open()
    await wrapper.find('[data-testid="passkey-name"]').setValue('Phone')
    await wrapper.find('form [data-testid="passkey-add"]').trigger('click')
    await wrapper.find('[data-testid="passkey-name"]').element.closest('form')!.dispatchEvent(new Event('submit', { cancelable: true }))
    await flushPromises()
    expect(call).toHaveBeenCalledWith('passkeys.registerOptions', {})
    expect(browser.register).toHaveBeenCalledWith({ optionsJSON: created.options })
    expect(call).toHaveBeenCalledWith('passkeys.registerVerify', { name: 'Phone', response: answer })
    expect(add).toHaveBeenCalledWith(expect.objectContaining({ title: 'Passkey added', color: 'success' }))
    wrapper.unmount()
  })

  it('tells the person when they cancelled, without technical words', async () => {
    browser.register.mockRejectedValue(notAllowed())
    const wrapper = await open()
    await wrapper.find('[data-testid="passkey-name"]').element.closest('form')!.dispatchEvent(new Event('submit', { cancelable: true }))
    await flushPromises()
    const problem = wrapper.find('[data-testid="passkey-problem"]')
    expect(problem.text()).toContain('The passkey was not added')
    expect(problem.text()).not.toMatch(/NotAllowedError|timed out or was not allowed/)
    expect(call).not.toHaveBeenCalledWith('passkeys.registerVerify', expect.anything())
    wrapper.unmount()
  })

  it('says so when the browser or device cannot use passkeys, and does not try', async () => {
    browser.supported.mockReturnValue(false)
    const wrapper = await open()
    expect(wrapper.find('[data-testid="passkey-unsupported"]').text()).toContain('cannot use passkeys')
    expect(wrapper.find('[data-testid="passkey-add"]').attributes('disabled')).toBeDefined()
    wrapper.unmount()
  })

  it('shows what the server refused', async () => {
    browser.register.mockResolvedValue(answer)
    call.mockImplementation(async (op: string) => {
      if (op === 'passkeys.list') return { items: [] }
      if (op === 'passkeys.registerOptions') return created
      throw new RpcError(401, 'We could not verify this passkey. Try again, or choose another way to continue.', { errorCode: 'passkey_invalid' })
    })
    const wrapper = await open()
    expect(text(wrapper)).toContain('No passkeys yet')
    await wrapper.find('[data-testid="passkey-name"]').element.closest('form')!.dispatchEvent(new Event('submit', { cancelable: true }))
    await flushPromises()
    expect(wrapper.find('[data-testid="passkey-problem"]').text()).toContain('We could not verify this passkey')
    wrapper.unmount()
  })

  it('renames a passkey', async () => {
    const wrapper = await open()
    await wrapper.find('[aria-label="Rename Work laptop"]').trigger('click')
    await wrapper.find('[data-testid="passkey-rename-input"]').setValue('  Home laptop ')
    await wrapper.find('[data-testid="passkey-rename-input"]').element.closest('form')!.dispatchEvent(new Event('submit', { cancelable: true }))
    await flushPromises()
    expect(call).toHaveBeenCalledWith('passkeys.rename', { id: laptop.id, name: 'Home laptop' })
    wrapper.unmount()
  })

  it('removes a passkey after a confirmation', async () => {
    const wrapper = await open()
    await wrapper.find('[aria-label="Remove Yubikey"]').trigger('click')
    await flushPromises()
    expect(document.body.textContent).toContain('Remove Yubikey?')
    const confirm = [...document.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Remove' && b.closest('[role="dialog"]'))!
    confirm.click()
    await flushPromises()
    expect(call).toHaveBeenCalledWith('passkeys.remove', { id: key.id })
    expect(add).toHaveBeenCalledWith(expect.objectContaining({ title: 'Passkey removed' }))
    wrapper.unmount()
  })
})

describe('MfaVerifier: passkey', () => {
  const methods = [{ type: 'passkey' as const }, { type: 'totp' as const }]
  async function open(kind: 'login' | 'step_up' = 'login') {
    const wrapper = await mountSuspended(MfaVerifier, { props: { methods, kind, trustDays: 7 }, global: { stubs: { UTooltip: { template: '<slot />' } } } })
    await flushPromises()
    return wrapper
  }
  const press = async (wrapper: Awaited<ReturnType<typeof open>>) => {
    await wrapper.find('[data-testid="passkey-verify"]').trigger('click')
    await flushPromises()
  }

  it('shows a passkey button instead of a code box, and finishes the sign-in with the answer', async () => {
    browser.authenticate.mockResolvedValue(answer)
    call.mockImplementation(async (op: string) => {
      if (op === 'auth.mfaPasskeyOptions') return created
      if (op === 'auth.mfaPasskeyVerify') return { status: 'authenticated', me: { id: 'u1' } }
      return undefined
    })
    const wrapper = await open()
    expect(wrapper.find('[data-testid="passkey-view"]').exists()).toBe(true)
    expect(wrapper.find('input[inputmode="numeric"]').exists()).toBe(false)
    expect(text(wrapper)).toContain('fingerprint, face, PIN or screen lock')
    await press(wrapper)
    expect(browser.authenticate).toHaveBeenCalledWith({ optionsJSON: created.options })
    expect(call).toHaveBeenCalledWith('auth.mfaPasskeyVerify', { response: answer })
    expect(wrapper.emitted('authenticated')?.[0]).toEqual([{ id: 'u1' }])
    wrapper.unmount()
  })

  it('finishes a step-up the same way', async () => {
    browser.authenticate.mockResolvedValue(answer)
    call.mockImplementation(async (op: string) => op === 'auth.mfaPasskeyOptions' ? created : { status: 'stepped_up', context: 'sensitive' })
    const wrapper = await open('step_up')
    await press(wrapper)
    expect(wrapper.emitted('steppedUp')).toHaveLength(1)
    wrapper.unmount()
  })

  it('keeps the other ways open when the prompt is cancelled', async () => {
    browser.authenticate.mockRejectedValue(notAllowed())
    call.mockResolvedValue(created)
    const wrapper = await open()
    await press(wrapper)
    expect(wrapper.find('[role="alert"]').text()).toContain('The passkey check was cancelled')
    expect(wrapper.emitted('authenticated')).toBeUndefined()
    expect(text(wrapper)).toContain('Or use another way:Authenticator')
    wrapper.unmount()
  })

  it('says when the passkey is not the person\'s, and when the device cannot do passkeys', async () => {
    browser.authenticate.mockResolvedValue(answer)
    call.mockImplementation(async (op: string) => {
      if (op === 'auth.mfaPasskeyOptions') return created
      throw new RpcError(401, 'This passkey is not registered for your account. Choose another way to continue.', { errorCode: 'passkey_unknown' })
    })
    const wrapper = await open()
    await press(wrapper)
    expect(wrapper.find('[role="alert"]').text()).toContain('not registered for your account')
    expect(wrapper.emitted('expired')).toBeUndefined()
    wrapper.unmount()

    browser.supported.mockReturnValue(false)
    useState('passkey-checked').value = false
    const old = await open()
    await press(old)
    expect(old.find('[role="alert"]').text()).toContain('cannot use passkeys')
    old.unmount()
  })

  it('ends the sign-in when the session is gone', async () => {
    browser.authenticate.mockResolvedValue(answer)
    call.mockImplementation(async (op: string) => {
      if (op === 'auth.mfaPasskeyOptions') return created
      throw new RpcError(401, 'Invalid or expired verification session', { errorCode: 'mfa_invalid' })
    })
    const wrapper = await open()
    await press(wrapper)
    expect(wrapper.emitted('expired')).toHaveLength(1)
    wrapper.unmount()
  })
})
