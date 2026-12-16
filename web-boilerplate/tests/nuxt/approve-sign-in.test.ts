import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import type { Me } from '#shared/types/api'
import type { MfaMethodOption, PendingApproval } from '#shared/types/identity-spec'
import { RpcError } from '~/utils/rpc-error'
import ApprovalPrompt from '~/components/ApprovalPrompt.vue'
import MfaVerifier from '~/components/MfaVerifier.vue'

const call = vi.hoisted(() => vi.fn())
const add = vi.hoisted(() => vi.fn())
mockNuxtImport('useRpc', () => () => ({ call }))
mockNuxtImport('useToast', () => () => ({ add }))

const APPROVE: MfaMethodOption = { type: 'approve' }
const TOTP: MfaMethodOption = { type: 'totp' }
const global = { stubs: { UTooltip: { template: '<slot />' } } }
const PENDING = { status: 'pending', number: 47, expiresInSeconds: 110 }

function visibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
}

afterEach(() => {
  vi.useRealTimers()
  visibility('visible')
  document.body.innerHTML = ''
})

describe('MfaVerifier: approve on another device', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    call.mockReset()
    call.mockImplementation(async (op: string) => {
      if (op === 'auth.approveStart') return { number: 47, expiresInSeconds: 120, pollAfterSeconds: 2 }
      if (op === 'auth.approveStatus') return PENDING
      return undefined
    })
  })

  async function mount(methods: MfaMethodOption[] = [APPROVE, TOTP], kind: 'login' | 'step_up' = 'login') {
    const wrapper = await mountSuspended(MfaVerifier, { props: { methods, kind, trustDays: 7 }, global })
    await flushPromises()
    return wrapper
  }
  const tick = async (ms: number) => {
    await vi.advanceTimersByTimeAsync(ms)
    await flushPromises()
  }
  const statusCalls = () => call.mock.calls.filter(([op]) => op === 'auth.approveStatus')

  it('asks for the request and shows the big number, the wait, the code link and the other methods below', async () => {
    const wrapper = await mount()
    expect(call).toHaveBeenCalledWith('auth.approveStart')
    expect(wrapper.find('[data-testid="approve-number"]').text()).toBe('47')
    expect(wrapper.text()).toContain('Waiting for your answer')
    expect(wrapper.text()).toContain('Approve on another device')
    expect(wrapper.text()).toContain('Didn\'t get it? Enter the code shown on your other device')
    expect(wrapper.text()).toContain('Not working? Use another way')
    expect(wrapper.findAll('section button').map(button => button.text()).join(' ')).toContain('Authenticator')
    expect(wrapper.find('[data-testid="approve-number"]').attributes('aria-label')).toBe('The number to pick is 47')
    wrapper.unmount()
  })

  it('animates the wait only when motion is welcome', async () => {
    const wrapper = await mount()
    const dots = wrapper.findAll('[data-testid="approve-view"] .rounded-full')
    expect(dots.length).toBe(3)
    expect(dots.every(dot => dot.classes().includes('motion-safe:animate-pulse'))).toBe(true)
    wrapper.unmount()
  })

  it('checks every 2 seconds and signs in when the other device approved', async () => {
    const wrapper = await mount()
    expect(statusCalls()).toHaveLength(0)
    await tick(2100)
    expect(statusCalls()).toHaveLength(1)
    await tick(2100)
    expect(statusCalls()).toHaveLength(2)
    call.mockImplementation(async (op: string) => op === 'auth.approveStatus' ? { status: 'authenticated', me: { id: 'me' } as Me } : undefined)
    await tick(2100)
    expect(wrapper.emitted('authenticated')).toEqual([[{ id: 'me' }]])
    const before = statusCalls().length
    await tick(10_000)
    expect(statusCalls()).toHaveLength(before)
    wrapper.unmount()
  })

  it('finishes a step-up the same way', async () => {
    const wrapper = await mount([APPROVE], 'step_up')
    call.mockImplementation(async (op: string) => op === 'auth.approveStatus' ? { status: 'stepped_up', context: 'sensitive' } : undefined)
    await tick(2100)
    expect(wrapper.emitted('steppedUp')).toHaveLength(1)
    wrapper.unmount()
  })

  it('stays quiet while the tab is hidden and checks again as soon as it is shown', async () => {
    const wrapper = await mount()
    visibility('hidden')
    await tick(12_000)
    expect(statusCalls()).toHaveLength(0)
    visibility('visible')
    document.dispatchEvent(new Event('visibilitychange'))
    await flushPromises()
    expect(statusCalls()).toHaveLength(1)
    wrapper.unmount()
  })

  it('says plainly when the sign-in was refused, and still offers the other ways', async () => {
    const wrapper = await mount()
    call.mockImplementation(async (op: string) => op === 'auth.approveStatus' ? { status: 'denied' } : undefined)
    await tick(2100)
    expect(wrapper.find('[data-testid="approve-ended"]').text()).toContain('The sign-in was refused')
    expect(wrapper.text()).toContain('Not working? Use another way')
    expect(wrapper.text()).not.toContain('Send a new request')
    expect(wrapper.text()).not.toMatch(/denied|errorCode|approval_/)
    wrapper.unmount()
  })

  it('tells the person a blocked device is blocked, and offers a fresh start', async () => {
    const wrapper = await mount()
    call.mockImplementation(async (op: string) => op === 'auth.approveStatus' ? { status: 'blocked' } : undefined)
    await tick(2100)
    expect(wrapper.find('[data-testid="approve-ended"]').text()).toContain('This device was blocked')
    await wrapper.findAll('button').find(button => button.text() === 'Start over')!.trigger('click')
    expect(wrapper.emitted('cancel')).toHaveLength(1)
    wrapper.unmount()
  })

  it('offers a new request when the old one ran out, and sends it', async () => {
    const wrapper = await mount()
    call.mockImplementation(async (op: string) => op === 'auth.approveStatus' ? { status: 'expired' } : { number: 82, expiresInSeconds: 120, pollAfterSeconds: 2 })
    await tick(2100)
    expect(wrapper.find('[data-testid="approve-ended"]').text()).toContain('The request ran out of time')
    await wrapper.findAll('button').find(button => button.text() === 'Send a new request')!.trigger('click')
    await flushPromises()
    expect(call.mock.calls.filter(([op]) => op === 'auth.approveStart')).toHaveLength(2)
    expect(wrapper.find('[data-testid="approve-number"]').text()).toBe('82')
    wrapper.unmount()
  })

  it('lets the person type the code from the other device instead of waiting', async () => {
    const wrapper = await mount()
    expect(wrapper.find('input[autocomplete="one-time-code"], input[inputmode="numeric"]').exists()).toBe(false)
    await wrapper.findAll('button').find(button => button.text().startsWith('Didn\'t get it?'))!.trigger('click')
    await flushPromises()
    const inputs = wrapper.findAll('input[inputmode="numeric"], input[autocomplete="one-time-code"]')
    expect(inputs.length).toBeGreaterThan(0)
    call.mockImplementation(async (op: string) => op === 'auth.mfaVerify' ? { status: 'authenticated', me: { id: 'me' } as Me } : PENDING)
    ;(wrapper.vm as unknown as { $: { setupState: { code: string } } }).$.setupState.code = '123456'
    await flushPromises()
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(call).toHaveBeenCalledWith('auth.mfaVerify', { method: 'approve', code: '123456' })
    expect(wrapper.emitted('authenticated')).toHaveLength(1)
    wrapper.unmount()
  })

  it('keeps quiet about checks that did not get through, and gives up quietly on a lost sign-in', async () => {
    const wrapper = await mount()
    call.mockImplementation(async (op: string) => {
      if (op === 'auth.approveStatus') throw new RpcError(0, 'Network down', { errorCode: 'network' })
      return undefined
    })
    await tick(2100)
    await tick(4100)
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('Waiting for your answer')
    call.mockImplementation(async (op: string) => {
      if (op === 'auth.approveStatus') throw new RpcError(401, 'Verification timed out', { errorCode: 'mfa_session_expired' })
      return undefined
    })
    await tick(10_000)
    expect(wrapper.emitted('expired')).toHaveLength(1)
    wrapper.unmount()
  })
})

describe('ApprovalPrompt', () => {
  const request: PendingApproval = {
    id: '0b1c2d3e-0000-4000-8000-000000000000',
    kind: 'login',
    action: null,
    actionLabel: null,
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 100_000).toISOString(),
    device: { browser: 'Chrome', os: 'Android', type: 'mobile', label: 'Chrome on Android' },
    ip: '8.8.8.8',
    location: { label: 'Manila, Philippines' },
    choices: [31, 47, 82],
    code: '123456'
  }

  beforeEach(() => {
    call.mockReset()
    add.mockReset()
    visibility('visible')
    useState<Me | null>('me').value = { id: 'u1', email: 'a@example.com' } as unknown as Me
    call.mockImplementation(async (op: string) => {
      if (op === 'approvals.pending') return { items: [request], serverTime: new Date().toISOString() }
      return { status: 'approved' }
    })
  })

  afterEach(() => {
    useState<Me | null>('me').value = null
  })

  async function open() {
    const wrapper = await mountSuspended(ApprovalPrompt)
    await flushPromises()
    await vi.waitFor(() => expect(document.querySelector('[data-testid="approval-prompt"]')).not.toBeNull())
    return wrapper
  }
  const buttons = () => ({
    approve: document.querySelector<HTMLButtonElement>('[data-testid="approval-approve"]')!,
    deny: document.querySelector<HTMLButtonElement>('[data-testid="approval-deny"]')!,
    block: document.querySelector<HTMLButtonElement>('[data-testid="approval-block"]')!
  })
  const choose = async (n: number) => {
    const input = [...document.querySelectorAll<HTMLInputElement>('input[name="approval-number"]')].find(i => i.value === String(n))!
    input.click()
    await flushPromises()
  }

  it('shows the sign-in on top of everything, with its details, the three numbers and the code', async () => {
    const wrapper = await open()
    const text = document.body.textContent!
    for (const part of ['Chrome', 'Android', 'Manila, Philippines', '8.8.8.8', '123 456', 'Approve', 'Deny', 'Block device']) expect(text).toContain(part)
    expect(document.querySelector('[role="dialog"]')!.className).toContain('z-70')
    expect(document.querySelector('[data-slot="overlay"]')!.className).toContain('z-70')
    expect([...document.querySelectorAll('input[name="approval-number"]')].map(i => (i as HTMLInputElement).value)).toEqual(['31', '47', '82'])
    expect(document.querySelector('[role="status"]')!.textContent).toContain('waiting for your answer')
    wrapper.unmount()
  })

  it('asks "Is this you signing in?" for a sign-in', async () => {
    const wrapper = await open()
    const dialog = document.querySelector('[role="dialog"]')!
    expect(dialog.textContent).toContain('Is this you signing in?')
    expect(dialog.textContent).toContain('Which number does the new device show?')
    expect(dialog.textContent).not.toContain('Wants to')
    wrapper.unmount()
  })

  describe('for a step-up', () => {
    const stepUp: PendingApproval = { ...request, kind: 'step_up', action: 'sessions.revoke', actionLabel: 'Sign out of another session', device: { browser: 'Chrome', os: 'Windows', type: 'desktop', label: 'Chrome on Windows' } }
    const text = () => document.querySelector('[role="dialog"]')!.textContent!

    it('says who wants to do what, and not that it is a sign-in', async () => {
      call.mockImplementation(async (op: string) => op === 'approvals.pending' ? { items: [stepUp], serverTime: new Date().toISOString() } : { status: 'approved' })
      const wrapper = await open()
      expect(text()).toContain('Is this you?')
      expect(text()).not.toContain('Is this you signing in?')
      expect(text()).toContain('Someone on Chrome on Windows wants to: Sign out of another session')
      expect(document.querySelector('[data-testid="approval-what"]')!.textContent).toContain('Sign out of another session')
      expect(text()).toContain('Which number does the other device show?')
      expect(document.querySelector('[role="status"]')!.textContent).toContain('Sign out of another session')
      wrapper.unmount()
    })

    it('shows a generic wish for an action it does not know', async () => {
      call.mockImplementation(async (op: string) => op === 'approvals.pending' ? { items: [{ ...stepUp, action: null, actionLabel: 'Make a sensitive change' }], serverTime: new Date().toISOString() } : { status: 'approved' })
      const wrapper = await open()
      expect(text()).toContain('wants to: Make a sensitive change')
      wrapper.unmount()
    })

    it('warns that blocking signs the asking device out', async () => {
      call.mockImplementation(async (op: string) => op === 'approvals.pending' ? { items: [stepUp], serverTime: new Date().toISOString() } : { status: 'approved' })
      const wrapper = await open()
      expect(document.querySelector('[data-testid="approval-block-note"]')!.textContent).toContain('signed out right away')
      wrapper.unmount()
    })

    it('numbers the queue as requests', async () => {
      const second = { ...stepUp, id: '0b1c2d3e-0000-4000-8000-000000000001', action: 'users.delete', actionLabel: 'Delete a user' }
      call.mockImplementation(async (op: string) => op === 'approvals.pending' ? { items: [stepUp, second], serverTime: new Date().toISOString() } : { status: 'approved' })
      const wrapper = await open()
      expect(document.querySelector('[data-testid="approval-queue"]')!.textContent).toContain('Request 1 of 2')
      expect(text()).toContain('Sign out of another session')
      document.querySelector<HTMLButtonElement>('[aria-label="Next request"]')!.click()
      await flushPromises()
      expect(document.querySelector('[data-testid="approval-queue"]')!.textContent).toContain('Request 2 of 2')
      expect(text()).toContain('Delete a user')
      wrapper.unmount()
    })

    it('says "request" when the wrong number was picked', async () => {
      let answered = false
      call.mockImplementation(async (op: string) => {
        if (op === 'approvals.pending') return { items: answered ? [] : [stepUp], serverTime: new Date().toISOString() }
        answered = true
        throw new RpcError(409, 'That was not the number on the other device, so it was denied.', { errorCode: 'approval_number_mismatch' })
      })
      const wrapper = await open()
      await choose(31)
      buttons().approve.click()
      await flushPromises()
      expect(add).toHaveBeenCalledWith(expect.objectContaining({ title: 'The request was denied' }))
      wrapper.unmount()
    })
  })

  it('cannot be approved until a number is picked, and then sends that number', async () => {
    const wrapper = await open()
    expect(buttons().approve.disabled).toBe(true)
    buttons().approve.click()
    expect(call).not.toHaveBeenCalledWith('approvals.approve', expect.anything())
    await choose(47)
    expect(buttons().approve.disabled).toBe(false)
    buttons().approve.click()
    await flushPromises()
    expect(call).toHaveBeenCalledWith('approvals.approve', { id: request.id, number: 47 })
    wrapper.unmount()
  })

  it('denies and blocks without a number', async () => {
    const wrapper = await open()
    buttons().deny.click()
    await flushPromises()
    expect(call).toHaveBeenCalledWith('approvals.deny', { id: request.id })
    wrapper.unmount()
    document.body.innerHTML = ''
    const again = await open()
    buttons().block.click()
    await flushPromises()
    expect(call).toHaveBeenCalledWith('approvals.block', { id: request.id })
    again.unmount()
  })

  it('says in plain words when the wrong number was picked', async () => {
    let answered = false
    call.mockImplementation(async (op: string) => {
      if (op === 'approvals.pending') return { items: answered ? [] : [request], serverTime: new Date().toISOString() }
      answered = true
      throw new RpcError(409, 'That was not the number on the new device, so the sign-in was denied.', { errorCode: 'approval_number_mismatch' })
    })
    const wrapper = await open()
    await choose(31)
    buttons().approve.click()
    await flushPromises()
    expect(add).toHaveBeenCalledWith(expect.objectContaining({ title: 'The sign-in was denied', description: expect.stringContaining('not the number on the new device') }))
    expect(document.querySelector('[data-testid="approval-prompt"]')).toBeNull()
    wrapper.unmount()
  })

  it('does not ask while the tab is hidden, and never shows an error when asking fails', async () => {
    visibility('hidden')
    call.mockRejectedValue(new RpcError(0, 'Network down', { errorCode: 'network' }))
    const wrapper = await mountSuspended(ApprovalPrompt)
    await flushPromises()
    expect(call).not.toHaveBeenCalled()
    visibility('visible')
    document.dispatchEvent(new Event('visibilitychange'))
    await flushPromises()
    expect(call).toHaveBeenCalledWith('approvals.pending')
    expect(document.querySelector('[role="alert"]')).toBeNull()
    expect(document.querySelector('[data-testid="approval-prompt"]')).toBeNull()
    wrapper.unmount()
  })

  it('shows nothing for someone who is signed out', async () => {
    useState<Me | null>('me').value = null
    const wrapper = await mountSuspended(ApprovalPrompt)
    await flushPromises()
    expect(call).not.toHaveBeenCalled()
    wrapper.unmount()
  })
})
