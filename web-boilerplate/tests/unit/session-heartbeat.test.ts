import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HEARTBEAT_ACTIVE_WINDOW_MS, HEARTBEAT_INTERVAL_MS, HEARTBEAT_MAX_BACKOFF_MS, createHeartbeat, type SharedStore } from '../../app/utils/session-heartbeat'

function memoryStore(): SharedStore & { data: Map<string, string> } {
  const data = new Map<string, string>()
  return { data, getItem: key => data.get(key) ?? null, setItem: (key, value) => void data.set(key, value) }
}

let visible = true

function tab(store: SharedStore | null, id: string, send = vi.fn(async () => undefined)) {
  const heartbeat = createHeartbeat({ send, isVisible: () => visible, store, tabId: id })
  return { heartbeat, send }
}

const sentValues = (send: ReturnType<typeof vi.fn>) => send.mock.calls.map(call => call[0])

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-06-01T12:00:00Z'))
  visible = true
})

afterEach(() => {
  vi.useRealTimers()
})

describe('heartbeat: one tab', () => {
  it('sends every 30 seconds while the tab is visible', async () => {
    const { heartbeat, send } = tab(null, 'a')
    heartbeat.start()
    expect(send).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS)
    expect(send).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS * 3)
    expect(send).toHaveBeenCalledTimes(4)
    heartbeat.stop()
  })

  it('sends nothing while the tab is hidden, and one beat as soon as it is shown again', async () => {
    const { heartbeat, send } = tab(null, 'a')
    heartbeat.start()
    visible = false
    heartbeat.visibilityChanged()
    await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS * 5)
    expect(send).not.toHaveBeenCalled()
    visible = true
    heartbeat.visibilityChanged()
    await vi.advanceTimersByTimeAsync(0)
    expect(send).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS)
    expect(send).toHaveBeenCalledTimes(2)
    heartbeat.stop()
  })

  it('a timer that fires while the tab has just been hidden sends nothing', async () => {
    const { heartbeat, send } = tab(null, 'a')
    heartbeat.start()
    await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS - 1)
    visible = false
    await vi.advanceTimersByTimeAsync(1)
    expect(send).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS * 3)
    expect(send).not.toHaveBeenCalled()
    heartbeat.stop()
  })

  it('says active only after real input in the last few minutes', async () => {
    const { heartbeat, send } = tab(null, 'a')
    heartbeat.start()
    await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS)
    expect(sentValues(send)).toEqual([false])
    heartbeat.noteInput()
    await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS)
    expect(sentValues(send)).toEqual([false, true])
    await vi.advanceTimersByTimeAsync(HEARTBEAT_ACTIVE_WINDOW_MS)
    const sent = sentValues(send)
    expect(sent.at(-1)).toBe(false)
    expect(sent.slice(0, 5)).toEqual([false, true, true, true, false])
    heartbeat.stop()
  })

  it('stops for good: no more beats, and an answer on its way changes nothing', async () => {
    let finish!: () => void
    const send = vi.fn(() => new Promise<void>((resolve) => {
      finish = resolve
    }))
    const { heartbeat } = tab(null, 'a', send)
    heartbeat.start()
    await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS)
    expect(send).toHaveBeenCalledTimes(1)
    heartbeat.stop()
    finish()
    await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS * 5)
    expect(send).toHaveBeenCalledTimes(1)
    expect(heartbeat.running).toBe(false)
    heartbeat.visibilityChanged()
    heartbeat.noteInput()
    await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS)
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('can start again after sign-in', async () => {
    const { heartbeat, send } = tab(null, 'a')
    heartbeat.start()
    heartbeat.stop()
    heartbeat.start()
    await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS)
    expect(send).toHaveBeenCalledTimes(1)
    heartbeat.stop()
  })

  it('never throws and backs off while sending fails, then goes back to the normal pace', async () => {
    let failing = true
    const send = vi.fn(async () => {
      if (failing) throw new Error('offline')
    })
    const { heartbeat } = tab(null, 'a', send)
    heartbeat.start()
    await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS)
    expect(send).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS * 2 - 1)
    expect(send).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(send).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS * 4)
    expect(send).toHaveBeenCalledTimes(3)
    failing = false
    await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS * 8)
    expect(send).toHaveBeenCalledTimes(4)
    await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS)
    expect(send).toHaveBeenCalledTimes(5)
    heartbeat.stop()
  })

  it('never waits longer than five minutes between tries', async () => {
    const send = vi.fn(async () => {
      throw new Error('offline')
    })
    const { heartbeat } = tab(null, 'a', send)
    heartbeat.start()
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MAX_BACKOFF_MS * 10)
    const before = send.mock.calls.length
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MAX_BACKOFF_MS)
    expect(send.mock.calls.length - before).toBe(1)
    heartbeat.stop()
  })

  it('does not send two beats at once', async () => {
    let finish!: () => void
    const send = vi.fn(() => new Promise<void>((resolve) => {
      finish = resolve
    }))
    const { heartbeat } = tab(null, 'a', send)
    heartbeat.start()
    await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS)
    heartbeat.visibilityChanged()
    heartbeat.visibilityChanged()
    await vi.advanceTimersByTimeAsync(0)
    expect(send).toHaveBeenCalledTimes(1)
    finish()
    heartbeat.stop()
  })
})

describe('heartbeat: several tabs', () => {
  it('only one of two visible tabs sends', async () => {
    const store = memoryStore()
    const a = tab(store, 'a')
    const b = tab(store, 'b')
    a.heartbeat.start()
    await vi.advanceTimersByTimeAsync(10_000)
    b.heartbeat.start()
    await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS * 10)
    const total = a.send.mock.calls.length + b.send.mock.calls.length
    // Ten and a third intervals have passed: about one beat per interval in total, not two.
    expect(total).toBeGreaterThanOrEqual(10)
    expect(total).toBeLessThanOrEqual(11)
    a.heartbeat.stop()
    b.heartbeat.stop()
  })

  it('a hidden tab never sends, and the visible one carries on', async () => {
    const store = memoryStore()
    const hidden = createHeartbeat({ send: vi.fn(async () => undefined), isVisible: () => false, store, tabId: 'hidden' })
    const shown = tab(store, 'shown')
    hidden.start()
    shown.heartbeat.start()
    await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS * 4)
    expect(shown.send).toHaveBeenCalledTimes(4)
    hidden.stop()
    shown.heartbeat.stop()
  })

  it('another tab takes over when the sending tab is closed', async () => {
    const store = memoryStore()
    const a = tab(store, 'a')
    const b = tab(store, 'b')
    a.heartbeat.start()
    b.heartbeat.start()
    await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS * 2)
    a.heartbeat.stop()
    const before = b.send.mock.calls.length
    await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS * 3)
    expect(b.send.mock.calls.length - before).toBeGreaterThanOrEqual(2)
    b.heartbeat.stop()
  })

  it('shows the tab again: it sends at once unless another tab has just sent', async () => {
    const store = memoryStore()
    const a = tab(store, 'a')
    a.heartbeat.start()
    await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS)
    expect(a.send).toHaveBeenCalledTimes(1)
    const b = tab(store, 'b')
    b.heartbeat.start()
    b.heartbeat.visibilityChanged()
    await vi.advanceTimersByTimeAsync(0)
    expect(b.send).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS)
    a.heartbeat.stop()
    b.heartbeat.stop()
  })

  it('input in one tab makes the beat of another tab active', async () => {
    const store = memoryStore()
    const sender = tab(store, 'sender')
    const other = tab(store, 'other')
    sender.heartbeat.start()
    await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS)
    expect(sentValues(sender.send)).toEqual([false])
    other.heartbeat.noteInput()
    await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS)
    expect(sentValues(sender.send)).toEqual([false, true])
    sender.heartbeat.stop()
  })

  it('works when storage is blocked: the tab sends for itself', async () => {
    const broken: SharedStore = {
      getItem: () => {
        throw new Error('blocked')
      },
      setItem: () => {
        throw new Error('blocked')
      }
    }
    const { heartbeat, send } = tab(broken, 'a')
    heartbeat.start()
    heartbeat.noteInput()
    await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS * 2)
    expect(sentValues(send)).toEqual([true, true])
    heartbeat.stop()
  })
})
