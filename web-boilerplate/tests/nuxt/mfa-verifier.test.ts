import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import type { MfaMethodOption } from '#shared/types/identity-spec'
import { RpcError } from '~/utils/rpc-error'
import MfaVerifier from '~/components/MfaVerifier.vue'

const call = vi.hoisted(() => vi.fn())

mockNuxtImport('useRpc', () => () => ({ call }))

const SMS: MfaMethodOption = { type: 'sms', target: '+63•••••4567' }
const EMAIL: MfaMethodOption = { type: 'email', target: 'a•••@example.com' }
const TOTP: MfaMethodOption = { type: 'totp' }
const global = {}

async function mount(methods: MfaMethodOption[]) {
  const wrapper = await mountSuspended(MfaVerifier, { props: { methods, kind: 'login' } })
  await flushPromises()
  const pick = async (label: string) => {
    await wrapper.findAll('section button').find(button => button.text().includes(label))!.trigger('click')
    await flushPromises()
  }
  return { wrapper, pick }
}

beforeEach(() => {
  call.mockReset()
  call.mockResolvedValue({ method: 'sms', resendAfterSeconds: 60, expiresInSeconds: 300 })
})

describe('MfaVerifier', () => {
  it('offers only the other methods this person has set up', async () => {
    const { wrapper } = await mount([SMS, TOTP])
    const options = wrapper.findAll('section button').map(button => button.text())
    expect(options).toHaveLength(1)
    expect(options[0]).toContain('Authenticator')
    expect(wrapper.text()).not.toContain('Backup codes')
    expect(wrapper.text()).toContain('Code not arriving? Use another way')
  })

  it('shows no other options when there is only one method, and says what to do instead', async () => {
    const { wrapper } = await mount([EMAIL])
    expect(wrapper.find('section').exists()).toBe(false)
    expect(wrapper.text()).toContain('Check your spam folder')
  })

  it('keeps a code that was already sent when switching away and back', async () => {
    const { wrapper, pick } = await mount([SMS, EMAIL, TOTP])
    expect(call.mock.calls).toEqual([['auth.mfaChallenge', { method: 'sms' }]])
    await pick('Authenticator')
    expect(call).toHaveBeenCalledTimes(1)
    await pick('SMS')
    expect(call).toHaveBeenCalledTimes(1)
    expect(wrapper.text()).toContain('We are sending a 6-digit code to +63•••••4567')
    await pick('Email')
    expect(call).toHaveBeenLastCalledWith('auth.mfaChallenge', { method: 'email' })
  })

  it('keeps the other methods usable when too many codes were requested for one', async () => {
    call.mockRejectedValueOnce(new RpcError(429, 'Too many codes requested', { errorCode: 'rate_limited', details: { retryAfter: 600 } }))
    const { wrapper, pick } = await mount([EMAIL, SMS])
    expect(wrapper.text()).toContain('You have asked for several codes already. Use another way below')
    await pick('SMS')
    expect(wrapper.text()).toContain('We are sending a 6-digit code to +63•••••4567')
    expect(wrapper.findAll('input').every(input => input.attributes('disabled') === undefined)).toBe(true)
  })

  it('offers to trust the device only at sign-in and only when the organization allows it', async () => {
    const trustBox = async (props: object) => (await mountSuspended(MfaVerifier, { props: { methods: [TOTP], kind: 'login', ...props }, global })).find('[role="checkbox"]').exists()
    expect(await trustBox({ trustDays: 7 })).toBe(true)
    expect(await trustBox({ trustDays: 0 })).toBe(false)
    expect(await trustBox({ trustDays: 7, kind: 'step_up' })).toBe(false)
  })

  it('asks the server to trust the device only when the box is ticked', async () => {
    const verify = async (tick: boolean) => {
      call.mockReset()
      call.mockResolvedValue({ status: 'authenticated', me: { id: 'u1' } })
      const wrapper = await mountSuspended(MfaVerifier, { props: { methods: [{ type: 'backup' } as MfaMethodOption], kind: 'login', trustDays: 7 }, global })
      expect(wrapper.text()).toContain('Remember and trust this device for 7 days')
      expect(wrapper.find('button[aria-label="What does remembering this device mean?"]').exists()).toBe(true)
      await wrapper.find('input[autocomplete="off"]').setValue('abcd-efgh')
      if (tick) await wrapper.find('[role="checkbox"]').trigger('click')
      await wrapper.find('form').trigger('submit')
      await flushPromises()
      return call.mock.calls.find(([op]) => op === 'auth.mfaVerify')![1]
    }
    expect(await verify(false)).toEqual({ method: 'backup', code: 'abcd-efgh' })
    expect(await verify(true)).toEqual({ method: 'backup', code: 'abcd-efgh', rememberDevice: true })
  })

  it('sends the code for the newly chosen method when the first one is still being sent', async () => {
    let finish!: (value: unknown) => void
    call.mockImplementationOnce(() => new Promise((resolve) => {
      finish = resolve
    }))
    const { wrapper, pick } = await mount([SMS, EMAIL])
    await pick('Email')
    expect(call).toHaveBeenCalledTimes(1)
    finish({ method: 'sms', resendAfterSeconds: 60, expiresInSeconds: 300 })
    await flushPromises()
    expect(call).toHaveBeenLastCalledWith('auth.mfaChallenge', { method: 'email' })
    expect(wrapper.text()).toContain('We are sending a 6-digit code to a•••@example.com')
  })
})
