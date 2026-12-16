import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, type VueWrapper } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import type { SystemStatus } from '#shared/types/api'
import { RpcError } from '~/utils/rpc-error'
import LoginPage from '~/pages/login.vue'
import SignupPage from '~/pages/signup.vue'
import ForgotPage from '~/pages/forgot-password.vue'
import ResetPage from '~/pages/reset-password.vue'
import RecoveryPage from '~/pages/recovery.vue'

const call = vi.hoisted(() => vi.fn())

mockNuxtImport('useRpc', () => () => ({ call }))

const OFF = { enabled: false as const, message: null, until: null }

function setStatus(features: SystemStatus['features'] = {}) {
  useState<SystemStatus | null>('system-status').value = { maintenance: { active: false, message: null, endsAt: null }, features, upcoming: [] }
}

const GATES = {
  signup: { feature: 'auth.signup', link: 'Create an account', url: SignupPage, wording: 'Sign-up is temporarily unavailable' },
  forgot: { feature: 'auth.password-reset', link: 'Forgot password?', url: ForgotPage, wording: 'Password reset is unavailable' }
} as const

function text(wrapper: { text: () => string }) {
  return wrapper.text().replace(/\s+/g, ' ')
}

async function settle() {
  await flushPromises()
  await new Promise(resolve => setTimeout(resolve, 30))
  await flushPromises()
}

beforeEach(() => {
  call.mockReset()
  call.mockImplementation(async (op: string) => {
    if (op === 'auth.oauthProviders') return { providers: [] }
    if (op === 'auth.mfaPending') return null
    return undefined
  })
  window.location.hash = ''
  setStatus()
})

const hasOrLine = (wrapper: VueWrapper) => wrapper.findAll('[data-slot="label"]').some(label => label.text() === 'or')

describe('login page links follow the feature switches', () => {
  it('shows the sign-up and forgot password links while both are on', async () => {
    const wrapper = await mountSuspended(LoginPage)
    expect(text(wrapper)).toContain('Create an account')
    expect(text(wrapper)).toContain('Forgot password?')
    expect(wrapper.find('a[href="/signup"]').exists()).toBe(true)
    expect(wrapper.find('a[href="/forgot-password"]').exists()).toBe(true)
  })

  it.each(Object.entries(GATES))('hides the %s link when its switch is off, and keeps the other', async (name, gate) => {
    setStatus({ [gate.feature]: OFF })
    const wrapper = await mountSuspended(LoginPage)
    expect(text(wrapper)).not.toContain(gate.link)
    const other = Object.entries(GATES).find(([key]) => key !== name)![1]
    expect(text(wrapper)).toContain(other.link)
  })

  it.each([
    ['sign-up is on', {}, [], true],
    ['sign-up is off and there is no social sign-in or passkey', { 'auth.signup': OFF, 'auth.passkey': OFF }, [], false],
    ['only the passkey button follows', { 'auth.signup': OFF }, [], true]
  ])('shows the "or" line only when something follows it: %s', async (_, features, providers, shown) => {
    clearNuxtData()
    setStatus(features)
    call.mockImplementation(async (op: string) => op === 'auth.oauthProviders' ? { providers } : null)
    const wrapper = await mountSuspended(LoginPage)
    await flushPromises()
    await vi.waitFor(() => expect(hasOrLine(wrapper)).toBe(shown))
    wrapper.unmount()
  })

  it('shows the passkey button, and hides it when its switch is off', async () => {
    for (const [features, shown] of [[{}, true], [{ 'auth.passkey': OFF }, false]] as const) {
      clearNuxtData()
      setStatus(features)
      call.mockImplementation(async (op: string) => op === 'auth.oauthProviders' ? { providers: [] } : null)
      const wrapper = await mountSuspended(LoginPage)
      await flushPromises()
      await vi.waitFor(() => expect(wrapper.find('[data-testid="passkey-sign-in"]').exists()).toBe(shown))
      expect(wrapper.text().includes('Sign in with a passkey')).toBe(shown)
      wrapper.unmount()
    }
  })

  it('hides both links when both are off', async () => {
    setStatus({ 'auth.signup': OFF, 'auth.password-reset': OFF })
    const wrapper = await mountSuspended(LoginPage)
    expect(wrapper.find('a[href="/signup"]').exists()).toBe(false)
    expect(wrapper.find('a[href="/forgot-password"]').exists()).toBe(false)
  })
})

describe.each(Object.entries(GATES))('%s page opened directly', (_name, gate) => {
  it('shows a short unavailable screen with a way back, and no form', async () => {
    setStatus({ [gate.feature]: { ...OFF, message: 'Back at 10 PM' } })
    const wrapper = await mountSuspended(gate.url)
    expect(text(wrapper)).toContain('unavailable')
    expect(text(wrapper)).toContain('Back at 10 PM')
    expect(wrapper.find('form').exists()).toBe(false)
    expect(wrapper.find('input').exists()).toBe(false)
    expect(wrapper.find('a[href="/login"]').exists()).toBe(true)
  })

  it('falls back to plain wording when there is no custom message', async () => {
    setStatus({ [gate.feature]: OFF })
    const wrapper = await mountSuspended(gate.url)
    expect(text(wrapper)).toContain(gate.wording)
    expect(text(wrapper)).toMatch(/temporarily unavailable|try again later/i)
  })

  it('shows the form while the feature is on', async () => {
    const wrapper = await mountSuspended(gate.url)
    expect(wrapper.find('form').exists()).toBe(true)
  })
})

describe('reset link from an email', () => {
  it('shows the unavailable screen when password reset is off, even with a valid token', async () => {
    window.location.hash = `#token=${'A'.repeat(43)}`
    setStatus({ 'auth.password-reset': OFF })
    const wrapper = await mountSuspended(ResetPage)
    await settle()
    expect(text(wrapper)).toContain('Password reset is unavailable')
    expect(wrapper.find('form').exists()).toBe(false)
    expect(wrapper.find('a[href="/login"]').exists()).toBe(true)
  })

  it('shows the form with a token while it is on', async () => {
    window.location.hash = `#token=${'A'.repeat(43)}`
    const wrapper = await mountSuspended(ResetPage)
    await settle()
    expect(wrapper.find('form').exists()).toBe(true)
    expect(wrapper.find('[data-testid="password-strength"]').exists()).toBe(true)
  })
})

const disabledOnSubmit = new RpcError(503, 'Sign-up is temporarily unavailable.', { errorCode: 'feature_disabled', details: { feature: 'auth.signup' } })

describe('a switch turned off while the form is open', () => {
  it('sign-up: a 503 feature_disabled on submit swaps the form for the unavailable screen', async () => {
    call.mockImplementation(async (op: string) => {
      if (op === 'auth.signup') throw disabledOnSubmit
      return op === 'auth.oauthProviders' ? { providers: [] } : undefined
    })
    const wrapper = await mountSuspended(SignupPage)
    const field = (autocomplete: string) => wrapper.find(`input[autocomplete="${autocomplete}"]`)
    await field('given-name').setValue('Ada')
    await field('family-name').setValue('Lovelace')
    await field('email').setValue('ada@example.com')
    const passwords = wrapper.findAll('input[autocomplete="new-password"]')
    await passwords[0]!.setValue('Sup3r-Secret-Passw0rd!')
    await passwords[1]!.setValue('Sup3r-Secret-Passw0rd!')
    await wrapper.find('form').trigger('submit')
    await settle()
    expect(call).toHaveBeenCalledWith('auth.signup', expect.objectContaining({ email: 'ada@example.com' }))
    expect(text(wrapper)).toContain('Sign-up is temporarily unavailable')
    expect(wrapper.find('form').exists()).toBe(false)
    expect(wrapper.find('a[href="/login"]').exists()).toBe(true)
    expect(text(wrapper)).not.toContain('Request failed')
  })

  it('forgot password: a 503 feature_disabled on submit swaps the form for the unavailable screen', async () => {
    call.mockImplementation(async (op: string) => {
      if (op === 'auth.forgotPassword') throw new RpcError(503, 'Password reset is temporarily unavailable.', { errorCode: 'feature_disabled' })
      return op === 'auth.oauthProviders' ? { providers: [] } : undefined
    })
    const wrapper = await mountSuspended(ForgotPage)
    await wrapper.find('input[type="email"]').setValue('ada@example.com')
    await wrapper.find('form').trigger('submit')
    await settle()
    expect(call).toHaveBeenCalledWith('auth.forgotPassword', expect.objectContaining({ email: 'ada@example.com' }))
    expect(text(wrapper)).toContain('Password reset is unavailable')
    expect(wrapper.find('form').exists()).toBe(false)
    expect(wrapper.find('a[href="/login"]').exists()).toBe(true)
  })

  it('reset password: a 503 feature_disabled on submit swaps the form for the unavailable screen', async () => {
    window.location.hash = `#token=${'A'.repeat(43)}`
    call.mockImplementation(async (op: string) => {
      if (op === 'auth.resetPassword') throw new RpcError(503, 'Off', { errorCode: 'feature_disabled' })
      return undefined
    })
    const wrapper = await mountSuspended(ResetPage)
    await settle()
    const passwords = wrapper.findAll('input[autocomplete="new-password"]')
    await passwords[0]!.setValue('Sup3r-Secret-Passw0rd!')
    await passwords[1]!.setValue('Sup3r-Secret-Passw0rd!')
    await wrapper.find('form').trigger('submit')
    await settle()
    expect(text(wrapper)).toContain('Password reset is unavailable')
    expect(wrapper.find('form').exists()).toBe(false)
  })

  it('sign-up still closes on the older signup_disabled answer', async () => {
    call.mockImplementation(async (op: string) => {
      if (op === 'auth.signup') throw new RpcError(403, 'Sign-up is currently closed', { errorCode: 'signup_disabled' })
      return op === 'auth.oauthProviders' ? { providers: [] } : undefined
    })
    const wrapper = await mountSuspended(SignupPage)
    await wrapper.find('input[autocomplete="given-name"]').setValue('Ada')
    await wrapper.find('input[autocomplete="family-name"]').setValue('Lovelace')
    await wrapper.find('input[autocomplete="email"]').setValue('ada@example.com')
    const passwords = wrapper.findAll('input[autocomplete="new-password"]')
    await passwords[0]!.setValue('Sup3r-Secret-Passw0rd!')
    await passwords[1]!.setValue('Sup3r-Secret-Passw0rd!')
    await wrapper.find('form').trigger('submit')
    await settle()
    expect(text(wrapper)).toContain('Sign-up is temporarily unavailable')
  })
})

describe('recovery and social sign-in respect their switches', () => {
  it('hides account recovery when switched off', async () => {
    setStatus({ 'auth.recovery': OFF })
    call.mockImplementation(async (op: string) => op === 'auth.mfaPending' ? { kind: 'login', context: 'login', methods: [{ type: 'totp' }], trustDays: 0 } : undefined)
    const wrapper = await mountSuspended(RecoveryPage)
    expect(text(wrapper)).toContain('Account recovery is unavailable')
    expect(wrapper.find('form').exists()).toBe(false)
  })
})
