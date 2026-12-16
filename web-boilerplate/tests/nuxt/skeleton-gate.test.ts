import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, nextTick, ref } from 'vue'
import { mount } from '@vue/test-utils'
import { useSkeletonGate } from '~/composables/useSkeletonGate'

function setup(options?: { delay?: number, minimum?: number }) {
  const busy = ref(false)
  let visible!: Readonly<Ref<boolean>>
  const wrapper = mount(defineComponent({
    setup() {
      visible = useSkeletonGate(busy, options)
      return () => h('div')
    }
  }))
  return { busy, visible: () => visible.value, wrapper }
}

describe('useSkeletonGate', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('never shows for an answer that comes back within the delay', async () => {
    const { busy, visible } = setup()
    busy.value = true
    await nextTick()
    vi.advanceTimersByTime(140)
    busy.value = false
    await nextTick()
    vi.advanceTimersByTime(1000)
    expect(visible()).toBe(false)
  })

  it('shows after the delay and stays for the minimum time once shown', async () => {
    const { busy, visible } = setup()
    busy.value = true
    await nextTick()
    expect(visible()).toBe(false)
    vi.advanceTimersByTime(150)
    expect(visible()).toBe(true)
    // The answer arrives right after it appeared.
    vi.advanceTimersByTime(50)
    busy.value = false
    await nextTick()
    expect(visible()).toBe(true)
    vi.advanceTimersByTime(349)
    expect(visible()).toBe(true)
    vi.advanceTimersByTime(2)
    expect(visible()).toBe(false)
  })

  it('hides at once when it has already been shown for long enough', async () => {
    const { busy, visible } = setup()
    busy.value = true
    await nextTick()
    vi.advanceTimersByTime(900)
    expect(visible()).toBe(true)
    busy.value = false
    await nextTick()
    expect(visible()).toBe(false)
  })

  it('keeps showing when a new load starts while it is waiting to hide', async () => {
    const { busy, visible } = setup()
    busy.value = true
    await nextTick()
    vi.advanceTimersByTime(160)
    busy.value = false
    await nextTick()
    busy.value = true
    await nextTick()
    vi.advanceTimersByTime(2000)
    expect(visible()).toBe(true)
  })

  it('honours custom timings and clears its timers when the page goes away', async () => {
    const { busy, visible, wrapper } = setup({ delay: 50, minimum: 100 })
    busy.value = true
    await nextTick()
    vi.advanceTimersByTime(50)
    expect(visible()).toBe(true)
    wrapper.unmount()
    expect(vi.getTimerCount()).toBe(0)
  })
})
