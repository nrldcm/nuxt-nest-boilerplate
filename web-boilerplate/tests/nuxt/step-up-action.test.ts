import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { RpcError } from '~/utils/rpc-error'
import { useRpc } from '~/composables/useRpc'
import { useStepUp } from '~/composables/useStepUp'

const transportCall = vi.hoisted(() => vi.fn())
mockNuxtImport('createRpcTransport', () => () => ({ call: transportCall }))

beforeEach(() => {
  transportCall.mockReset()
})

const stepUpRequired = () => new RpcError(403, 'Verify first', { errorCode: 'step_up_required', details: { context: 'sensitive' } })

/** The first try is refused, the retry (after the check) works. */
function refuseOnce() {
  let tries = 0
  transportCall.mockImplementation(async () => {
    tries += 1
    if (tries === 1) throw stepUpRequired()
    return { done: true }
  })
  return () => tries
}

describe('useRpc after step_up_required', () => {
  it('tells the step-up which operation asked, then retries that operation once', async () => {
    const tries = refuseOnce()
    const outcome = useRpc().call('sessions.revoke', { id: '0b1c2d3e-0000-4000-8000-000000000000', sid: 'x' } as never)
    await flushPromises()
    expect(useStepUp().state.value).toMatchObject({ open: true, context: 'sensitive', action: 'sessions.revoke' })
    useStepUp().done()
    expect(await outcome).toEqual({ done: true })
    expect(tries()).toBe(2)
    expect(transportCall).toHaveBeenLastCalledWith('sessions.revoke', expect.anything())
  })

  it('does not name an operation that is not on the list', async () => {
    refuseOnce()
    const outcome = useRpc().call('settings.update', {} as never)
    await flushPromises()
    expect(useStepUp().state.value.open).toBe(true)
    expect(useStepUp().state.value.action).toBeUndefined()
    useStepUp().done()
    await outcome
  })
})
