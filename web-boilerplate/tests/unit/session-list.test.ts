import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Session, SessionList } from '../../shared/types/api'
import { createPoller } from '../../app/utils/poller'
import { createSessionList, type SessionListQuery } from '../../app/utils/session-list'

const T = Date.parse('2026-06-01T12:00:00.000Z')
const iso = (offsetMs: number) => new Date(T + offsetMs).toISOString()

function session(id: string, patch: Partial<Session> = {}): Session {
  return {
    id, userId: 'u1', current: false, status: 'active', endReason: null, label: 'Chrome on Windows', browser: 'Chrome', os: 'Windows', deviceType: 'desktop',
    ip: '203.0.113.7', ipFirst: '203.0.113.7', location: null, authMethod: 'password', mfaMethod: null, app: null, createdAt: iso(-3_600_000), lastSeenAt: iso(-1000),
    lastActiveAt: iso(-1000), expiresAt: iso(86_400_000), endedAt: null, ...patch
  }
}

const ended = (id: string, patch: Partial<Session> = {}) => session(id, { status: 'terminated', endedAt: iso(-60_000), endReason: 'logout', ...patch })
const page = (items: Session[], nextCursor: string | null = null, serverTime = iso(0)): SessionList => ({ items, nextCursor, serverTime })

function setup(answer: (query: SessionListQuery, call: number) => SessionList | Promise<SessionList>) {
  const queries: SessionListQuery[] = []
  const list = createSessionList({
    api: {
      list: async (query) => {
        queries.push(query)
        return answer(query, queries.length)
      }
    },
    clock: () => T
  })
  return { list, queries }
}

describe('session list', () => {
  it('is loading until the first answer, then shows the current session first', async () => {
    const { list } = setup(() => page([session('other-0002'), session('this-0001', { current: true }), session('third-0003')]))
    expect(list.view().loading).toBe(true)
    expect(await list.refresh()).toBe(true)
    const view = list.view()
    expect(view.loading).toBe(false)
    expect(view.open.map(s => s.id)).toEqual(['this-0001', 'other-0002', 'third-0003'])
    expect(view.ended).toEqual([])
    expect(view.nextCursor).toBeNull()
  })

  it('does not ask for signed-out sessions until they are switched on', async () => {
    const { list, queries } = setup(() => page([session('this-0001', { current: true })]))
    await list.refresh()
    expect(queries[0]).toEqual({})
  })

  it('with signed-out sessions on: asks for them, keeps them apart and pages with the cursor', async () => {
    const { list, queries } = setup((query) => {
      if (query.cursor === 'c1') return page([ended('old-00005')], null)
      return page([session('this-0001', { current: true }), ended('gone-0003'), ended('gone-0004')], 'c1')
    })
    list.setIncludeEnded(true)
    await list.refresh()
    expect(queries[0]).toEqual({ include: 'ended' })
    expect(list.view().ended.map(s => s.id)).toEqual(['gone-0003', 'gone-0004'])
    expect(list.view().open.map(s => s.id)).toEqual(['this-0001'])
    expect(list.view().nextCursor).toBe('c1')

    expect(await list.loadMore()).toBe(true)
    expect(queries[1]).toEqual({ include: 'ended', cursor: 'c1' })
    expect(list.view().ended.map(s => s.id)).toEqual(['gone-0003', 'gone-0004', 'old-00005'])
    expect(list.view().nextCursor).toBeNull()
    expect(await list.loadMore()).toBe(true)
    expect(queries).toHaveLength(2)
  })

  it('a refresh keeps the pages loaded with "Show more" and never repeats a session', async () => {
    let round = 0
    const { list } = setup((query) => {
      if (query.cursor) return page([ended('old-00005'), ended('old-00006')], null)
      round += 1
      return page([session('this-0001', { current: true }), ended('gone-0003'), ...(round > 1 ? [ended('old-00005')] : [])], 'c1')
    })
    list.setIncludeEnded(true)
    await list.refresh()
    await list.loadMore()
    await list.refresh()
    expect(list.view().ended.map(s => s.id)).toEqual(['gone-0003', 'old-00005', 'old-00006'])
  })

  it('switching signed-out sessions off drops them at once', async () => {
    const { list } = setup(() => page([session('this-0001', { current: true }), ended('gone-0003')], 'c1'))
    list.setIncludeEnded(true)
    await list.refresh()
    expect(list.view().ended).toHaveLength(1)
    list.setIncludeEnded(false)
    expect(list.view().ended).toEqual([])
    expect(list.view().nextCursor).toBeNull()
    expect(list.view().includeEnded).toBe(false)
  })

  it('an answer for the old view is dropped and asked again for the new one', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const { list, queries } = setup(async (query) => {
      if (!query.include) {
        await gate
        return page([session('this-0001', { current: true })])
      }
      return page([session('this-0001', { current: true }), ended('gone-0003')])
    })
    const first = list.refresh()
    list.setIncludeEnded(true)
    release()
    await first
    expect(queries.map(q => q.include)).toEqual([undefined, 'ended'])
    expect(list.view().ended.map(s => s.id)).toEqual(['gone-0003'])
  })

  it('a disposed list ignores late answers and does not ask again', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const { list, queries } = setup(async () => {
      await gate
      return page([session('this-0001', { current: true })])
    })
    const pending = list.refresh()
    list.dispose()
    release()
    await pending
    expect(queries).toHaveLength(1)
    expect(list.view().open).toEqual([])
  })

  it('shows an error when the first load fails, and recovers with a retry', async () => {
    let fail = true
    const { list } = setup(() => {
      if (fail) throw new Error('boom')
      return page([session('this-0001', { current: true })])
    })
    expect(await list.refresh()).toBe(false)
    expect(list.view().error).toBeInstanceOf(Error)
    expect(list.view().loading).toBe(false)
    expect(list.view().open).toEqual([])
    fail = false
    const retry = list.refresh()
    expect(list.view().loading).toBe(true)
    expect(list.view().error).toBeNull()
    await retry
    expect(list.view().open).toHaveLength(1)
  })

  it('keeps the last list and says so when a later refresh fails, and clears the note on success', async () => {
    let fail = false
    const { list } = setup(() => {
      if (fail) throw new Error('boom')
      return page([session('this-0001', { current: true })])
    })
    await list.refresh()
    fail = true
    expect(await list.refresh()).toBe(false)
    expect(list.view().error).toBeNull()
    expect(list.view().refreshFailed).toBe(true)
    expect(list.view().open).toHaveLength(1)
    fail = false
    await list.refresh()
    expect(list.view().refreshFailed).toBe(false)
  })

  it('a failed "Show more" keeps what is on screen and can be tried again', async () => {
    let fail = true
    const { list } = setup((query) => {
      if (query.cursor) {
        if (fail) throw new Error('boom')
        return page([ended('old-00005')])
      }
      return page([session('this-0001', { current: true })], 'c1')
    })
    list.setIncludeEnded(true)
    await list.refresh()
    expect(await list.loadMore()).toBe(false)
    expect(list.view().moreFailed).toBe(true)
    expect(list.view().loadingMore).toBe(false)
    fail = false
    expect(await list.loadMore()).toBe(true)
    expect(list.view().moreFailed).toBe(false)
    expect(list.view().ended).toHaveLength(1)
  })

  it('reads the clock difference from the server time, so a wrong computer clock shows nothing wrong', async () => {
    const { list } = setup(() => page([session('this-0001', { current: true })], null, iso(2 * 3_600_000)))
    await list.refresh()
    expect(list.view().offset).toBe(2 * 3_600_000)
  })

  it('shows a session that ended since the last refresh as signed out', async () => {
    let round = 0
    const { list } = setup(() => {
      round += 1
      return round === 1 ? page([session('this-0001', { current: true }), session('other-0002')]) : page([session('this-0001', { current: true }), ended('other-0002', { endReason: 'revoked_by_user' })])
    })
    list.setIncludeEnded(true)
    await list.refresh()
    expect(list.view().open).toHaveLength(2)
    await list.refresh()
    expect(list.view().open.map(s => s.id)).toEqual(['this-0001'])
    expect(list.view().ended.map(s => s.id)).toEqual(['other-0002'])
  })
})

describe('poller', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  function make(run: () => Promise<boolean>, visible = { value: true }) {
    const poller = createPoller({ run, intervalMs: 15_000, isVisible: () => visible.value })
    return { poller, visible }
  }

  it('refreshes every 15 seconds while the tab is visible', async () => {
    const run = vi.fn(async () => true)
    const { poller } = make(run)
    poller.start()
    await vi.advanceTimersByTimeAsync(14_999)
    expect(run).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(run).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(45_000)
    expect(run).toHaveBeenCalledTimes(4)
    poller.stop()
  })

  it('pauses while hidden and refreshes at once when shown again', async () => {
    const run = vi.fn(async () => true)
    const { poller, visible } = make(run)
    poller.start()
    await vi.advanceTimersByTimeAsync(15_000)
    visible.value = false
    await vi.advanceTimersByTimeAsync(120_000)
    expect(run).toHaveBeenCalledTimes(1)
    visible.value = true
    poller.resume()
    await vi.advanceTimersByTimeAsync(0)
    expect(run).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(15_000)
    expect(run).toHaveBeenCalledTimes(3)
    poller.stop()
  })

  it('does not resume while hidden or after it was stopped', async () => {
    const run = vi.fn(async () => true)
    const { poller, visible } = make(run)
    poller.start()
    visible.value = false
    poller.resume()
    poller.stop()
    visible.value = true
    poller.resume()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(run).not.toHaveBeenCalled()
  })

  it('refreshNow (after an action) refreshes at once and restarts the wait', async () => {
    const run = vi.fn(async () => true)
    const { poller } = make(run)
    poller.start()
    await vi.advanceTimersByTimeAsync(10_000)
    await poller.refreshNow()
    expect(run).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(14_999)
    expect(run).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(run).toHaveBeenCalledTimes(2)
    poller.stop()
  })

  it('never runs two refreshes at once', async () => {
    let release!: () => void
    const run = vi.fn(() => new Promise<boolean>((resolve) => {
      release = () => resolve(true)
    }))
    const { poller } = make(run)
    poller.start()
    const one = poller.refreshNow()
    const two = poller.refreshNow()
    expect(run).toHaveBeenCalledTimes(1)
    release()
    await Promise.all([one, two])
    poller.stop()
  })

  it('backs off while refreshes fail, up to five minutes, and recovers after one success', async () => {
    let ok = false
    const run = vi.fn(async () => ok)
    const { poller } = make(run)
    poller.start()
    await vi.advanceTimersByTimeAsync(15_000)
    expect(run).toHaveBeenCalledTimes(1)
    expect(poller.delay()).toBe(30_000)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(run).toHaveBeenCalledTimes(2)
    expect(poller.delay()).toBe(60_000)
    for (let i = 0; i < 8; i++) await vi.advanceTimersByTimeAsync(300_000)
    expect(poller.delay()).toBe(300_000)
    ok = true
    await vi.advanceTimersByTimeAsync(300_000)
    expect(poller.failures).toBe(0)
    expect(poller.delay()).toBe(15_000)
    poller.stop()
  })

  it('treats a thrown error as a failure and keeps going', async () => {
    let throws = true
    const run = vi.fn(async () => {
      if (throws) throw new Error('boom')
      return true
    })
    const { poller } = make(run)
    poller.start()
    await vi.advanceTimersByTimeAsync(15_000)
    expect(poller.failures).toBe(1)
    throws = false
    await vi.advanceTimersByTimeAsync(30_000)
    expect(poller.failures).toBe(0)
    poller.stop()
  })
})
