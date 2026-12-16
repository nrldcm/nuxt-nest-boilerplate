import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import ResetPasswordModal from '~/components/ResetPasswordModal.vue'
import StepUpDialog from '~/components/StepUpDialog.vue'
import { StepUpCancelled, useStepUp } from '~/composables/useStepUp'

const { call, add } = vi.hoisted(() => ({ call: vi.fn(), add: vi.fn() }))

mockNuxtImport('useRpc', () => () => ({ call }))
mockNuxtImport('useToast', () => () => ({ add }))

beforeEach(() => {
  call.mockReset()
  add.mockReset()
  document.body.innerHTML = ''
})

describe('StepUpDialog', () => {
  it('opens above any window that is already open', async () => {
    call.mockResolvedValue({ required: true, methods: [{ type: 'totp' }] })
    const wrapper = await mountSuspended(StepUpDialog)
    const outcome = useStepUp().request('sensitive').catch(error => error)
    await flushPromises()
    const layer = document.querySelector('[role="dialog"]')!
    expect(layer.textContent).toContain('Confirm it is you')
    expect(layer.className).toContain('z-60')
    expect(document.querySelector('[data-slot="overlay"]')!.className).toContain('z-60')
    useStepUp().cancel()
    expect(await outcome).toBeInstanceOf(StepUpCancelled)
    wrapper.unmount()
  })
})

describe('StepUpDialog: what it is for', () => {
  let wrapper: Awaited<ReturnType<typeof mountSuspended>> | undefined
  async function open(request: () => Promise<void>) {
    call.mockResolvedValue({ required: true, methods: [{ type: 'totp' }] })
    wrapper = await mountSuspended(StepUpDialog)
    request().catch(() => undefined)
    await flushPromises()
  }
  afterEach(() => {
    useStepUp().cancel()
    wrapper?.unmount()
    wrapper = undefined
  })

  it('names the action in its title and sends it with the check', async () => {
    await open(() => useStepUp().request('sensitive', 'sessions.revoke'))
    const layer = document.querySelector('[role="dialog"]')!
    expect(layer.textContent).toContain('Sign out of another session')
    expect(layer.textContent).not.toContain('Confirm it is you:')
    expect(call).toHaveBeenCalledWith('auth.stepUpStart', { context: 'sensitive', action: 'sessions.revoke' })
  })

  it('keeps the plain title and sends no action when the operation is not on the list', async () => {
    await open(() => useStepUp().request('sensitive', 'settings.update'))
    expect(document.querySelector('[role="dialog"]')!.textContent).toContain('Confirm it is you')
    expect(call).toHaveBeenCalledWith('auth.stepUpStart', { context: 'sensitive' })
  })
})

describe('an action whose verification was cancelled', () => {
  const user = { id: 'u1', email: 'ana@example.com' }

  async function submitWith(error: Error) {
    call.mockRejectedValue(error)
    await mountSuspended(ResetPasswordModal, { props: { open: true, user: user as never } })
    await flushPromises()
    document.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }))
    await flushPromises()
    return document.body.textContent
  }

  it('leaves the window open without an error', async () => {
    const text = await submitWith(new StepUpCancelled())
    expect(text).toContain('Reset password')
    expect(text).not.toContain('went wrong')
    expect(add).not.toHaveBeenCalled()
  })

  it('still reports a real failure', async () => {
    await submitWith(new Error('boom'))
    expect(add).toHaveBeenCalledWith(expect.objectContaining({ color: 'error' }))
  })
})
