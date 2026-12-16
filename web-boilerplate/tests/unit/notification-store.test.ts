import { describe, expect, it, vi } from 'vitest'
import type { BulkAction, NotificationCounts, NotificationSummary } from '../../shared/types/api'
import { canDelete, contribution, createNotificationStore, shiftCounts, type NotificationApi } from '../../app/utils/notification-store'
import { EMPTY_COUNTS } from '../../app/utils/notification-meta'

let seq = 0
function item(overrides: Partial<NotificationSummary> = {}): NotificationSummary {
  seq += 1
  return {
    id: `id-${String(seq).padStart(3, '0')}`,
    category: 'security',
    type: 'security.new-device',
    severity: 'warning',
    title: `Title ${seq}`,
    body: 'Body',
    read: false,
    readAt: null,
    archivedAt: null,
    createdAt: new Date(Date.UTC(2026, 11, 14, 0, 0, 1000 - seq)).toISOString(),
    ...overrides
  }
}

function countsFor(list: NotificationSummary[]): NotificationCounts {
  const counts = structuredClone(EMPTY_COUNTS)
  for (const one of list) {
    const c = contribution(one)
    counts.inbox.total += c.inbox.total
    counts.inbox.unread += c.inbox.unread
    counts.archived.total += c.archived.total
    counts.all.total += c.all.total
    counts.all.unread += c.all.unread
    for (const key of ['critical', 'warning', 'info'] as const) counts.inbox.bySeverity[key] += c.inbox.bySeverity[key]
    for (const key of ['security', 'account', 'system', 'app'] as const) counts.inbox.byCategory[key] += c.inbox.byCategory[key]
  }
  return counts
}

function fakeApi(initial: NotificationSummary[], overrides: Partial<NotificationApi> = {}) {
  const rows = [...initial]
  const api: NotificationApi = {
    list: vi.fn(async (query) => {
      const filtered = rows.filter((row) => {
        const archived = row.archivedAt !== null
        if (query.box === 'inbox' && archived) return false
        if (query.box === 'archived' && !archived) return false
        if (query.unread && (row.read || archived)) return false
        return true
      })
      const start = query.cursor ? Number(query.cursor) : 0
      const slice = filtered.slice(start, start + query.limit)
      return { items: slice, nextCursor: start + query.limit < filtered.length ? String(start + query.limit) : null }
    }),
    counts: vi.fn(async () => countsFor(rows)),
    patch: vi.fn(async ({ id, read, archived }) => {
      const row = rows.find(entry => entry.id === id)!
      if (read !== undefined) {
        row.read = read
        row.readAt = read ? 'now' : null
      }
      if (archived !== undefined) {
        row.archivedAt = archived ? 'now' : null
        if (archived) row.read = true
      }
      return { notification: row, counts: countsFor(rows) }
    }),
    remove: vi.fn(async (id) => {
      rows.splice(rows.findIndex(entry => entry.id === id), 1)
      return { updated: 1, counts: countsFor(rows) }
    }),
    bulk: vi.fn(async ({ ids, action }: { ids: string[], action: BulkAction }) => {
      const results = ids.map((id) => {
        const row = rows.find(entry => entry.id === id)
        if (!row) return { id, status: 'not_found' as const }
        if (action === 'delete' && row.severity === 'critical' && !row.read) return { id, status: 'conflict' as const }
        if (action === 'read') row.read = true
        if (action === 'unread') row.read = false
        if (action === 'archive') {
          row.archivedAt = 'now'
          row.read = true
        }
        if (action === 'unarchive') row.archivedAt = null
        if (action === 'delete') rows.splice(rows.indexOf(row), 1)
        return { id, status: 'ok' as const }
      })
      return { results, counts: countsFor(rows) }
    }),
    readAll: vi.fn(async () => {
      for (const row of rows) if (row.archivedAt === null) row.read = true
      return { updated: 1, counts: countsFor(rows) }
    }),
    archiveRead: vi.fn(async () => {
      for (const row of rows) if (row.read && row.archivedAt === null) row.archivedAt = 'now'
      return { updated: 1, counts: countsFor(rows) }
    }),
    ...overrides
  }
  return { api, rows }
}

async function loaded(list: NotificationSummary[], overrides: Partial<NotificationApi> = {}, onError = vi.fn()) {
  const { api, rows } = fakeApi(list, overrides)
  const store = createNotificationStore({ api, pageSize: 3, onError, now: () => 'now' })
  await store.refreshCounts()
  await store.load()
  return { store, api, rows, onError }
}

describe('cursor paging', () => {
  it('loads the first page, follows the cursor and stops at the end without duplicates', async () => {
    const list = Array.from({ length: 7 }, () => item())
    const { store, api } = await loaded(list)
    expect(store.items.value).toHaveLength(3)
    expect(store.hasMore.value).toBe(true)
    await store.loadMore()
    await store.loadMore()
    expect(store.items.value.map(i => i.id)).toEqual(list.map(i => i.id))
    expect(store.hasMore.value).toBe(false)
    await store.loadMore()
    expect(api.list).toHaveBeenCalledTimes(3)
  })

  it('ignores a second loadMore while one is in flight', async () => {
    const list = Array.from({ length: 7 }, () => item())
    const { store, api } = await loaded(list)
    await Promise.all([store.loadMore(), store.loadMore()])
    expect(api.list).toHaveBeenCalledTimes(2)
    expect(new Set(store.items.value.map(i => i.id)).size).toBe(store.items.value.length)
  })

  it('drops a page that answers after the filters changed', async () => {
    const list = Array.from({ length: 7 }, () => item())
    let release: () => void = () => undefined
    const { store, api } = await loaded(list)
    const original = api.list as ReturnType<typeof vi.fn>
    const real = original.getMockImplementation()!
    original.mockImplementationOnce(async (query) => {
      await new Promise<void>((resolve) => {
        release = resolve
      })
      return real(query)
    })
    const pending = store.loadMore()
    await store.setFilters({ unread: true })
    release()
    await pending
    expect(store.items.value.every(i => !i.read)).toBe(true)
    expect(store.items.value).toHaveLength(3)
  })

  it('surfaces a failed first load and keeps the error', async () => {
    const { store, onError } = await loaded([], { list: async () => {
      throw new Error('boom')
    } })
    expect(store.error.value).toBeInstanceOf(Error)
    expect(onError).toHaveBeenCalled()
    expect(store.loading.value).toBe(false)
  })
})

describe('optimistic updates and count reconciliation', () => {
  it('marks read at once, then takes the exact counts from the server', async () => {
    const list = [item({ severity: 'critical' }), item(), item()]
    const { store, api } = await loaded(list)
    expect(store.counts.value.inbox.unread).toBe(3)
    let seenDuring = -1
    ;(api.patch as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
      seenDuring = store.counts.value.inbox.unread
      return { counts: { ...countsFor(list.map((l, i) => i === 0 ? { ...l, read: true } : l)), inbox: { ...countsFor(list).inbox, unread: 2, total: 3 } } }
    })
    await store.setRead(list[0]!.id, true)
    expect(seenDuring).toBe(2)
    expect(store.items.value[0]!.read).toBe(true)
    expect(store.counts.value.inbox.unread).toBe(2)
  })

  it('lets the server win when it disagrees with the optimistic guess', async () => {
    const list = [item(), item()]
    const { store } = await loaded(list, {
      patch: async () => ({ counts: { ...countsFor(list), inbox: { ...countsFor(list).inbox, unread: 7 } } })
    })
    await store.setRead(list[0]!.id, true)
    expect(store.counts.value.inbox.unread).toBe(7)
  })

  it('rolls the row and the counts back when the request fails, and reports it', async () => {
    const list = [item(), item()]
    const { store, onError } = await loaded(list, { patch: async () => {
      throw new Error('nope')
    } })
    const before = JSON.parse(JSON.stringify(store.counts.value))
    await store.setRead(list[0]!.id, true)
    expect(store.items.value[0]!.read).toBe(false)
    expect(store.counts.value).toEqual(before)
    expect(onError).toHaveBeenCalledTimes(1)
  })

  it('archive moves a row out of the inbox view and counts it as archived and read', async () => {
    const list = [item(), item(), item()]
    const { store } = await loaded(list)
    await store.setArchived(list[1]!.id, true)
    expect(store.items.value.map(i => i.id)).not.toContain(list[1]!.id)
    expect(store.counts.value.inbox.unread).toBe(2)
    expect(store.counts.value.inbox.total).toBe(2)
    expect(store.counts.value.archived.total).toBe(1)
    expect(store.counts.value.all.total).toBe(3)
  })

  it('is idempotent: marking a read item read changes no count', () => {
    const read = item({ read: true, readAt: 'x' })
    const base = countsFor([read, item()])
    expect(shiftCounts(base, read, { ...read })).toEqual(base)
  })

  it('never lets a count go negative', () => {
    const unread = item()
    expect(shiftCounts(structuredClone(EMPTY_COUNTS), unread, null).inbox.unread).toBe(0)
  })

  it('delete removes the row and the server counts are adopted', async () => {
    const list = [item({ read: true }), item(), item()]
    const { store, rows } = await loaded(list)
    expect(await store.remove(list[0]!.id)).toBe(true)
    expect(rows).toHaveLength(2)
    expect(store.counts.value.all.total).toBe(2)
  })

  it('refuses to delete an unread critical notification without calling the API', async () => {
    const list = [item({ severity: 'critical' })]
    const { store, api } = await loaded(list)
    expect(canDelete(list[0]!)).toBe(false)
    expect(await store.remove(list[0]!.id)).toBe(false)
    expect(api.remove).not.toHaveBeenCalled()
    expect(store.items.value).toHaveLength(1)
  })

  it('a stale poll cannot overwrite counts while a mutation is in flight', async () => {
    const list = [item(), item()]
    let finish: () => void = () => undefined
    const { store, api } = await loaded(list)
    const patch = api.patch as ReturnType<typeof vi.fn>
    const real = patch.getMockImplementation()!
    patch.mockImplementationOnce(async (input) => {
      await new Promise<void>((resolve) => {
        finish = resolve
      })
      return real(input)
    })
    const mutation = store.setRead(list[0]!.id, true)
    await store.refreshCounts()
    expect(store.counts.value.inbox.unread).toBe(1)
    finish()
    await mutation
    expect(store.counts.value.inbox.unread).toBe(1)
  })
})

describe('bulk actions', () => {
  it('applies, then reconciles with the server counts', async () => {
    const list = [item(), item(), item()]
    const { store, api } = await loaded(list)
    const result = await store.bulk([list[0]!.id, list[1]!.id], 'read')
    expect(result).toEqual({ ok: 2, failed: 0 })
    expect(api.bulk).toHaveBeenCalledWith({ ids: [list[0]!.id, list[1]!.id], action: 'read' })
    expect(store.counts.value.inbox.unread).toBe(1)
  })

  it('puts back the rows the server refused and keeps the counts exact', async () => {
    const list = [item({ severity: 'critical', read: true }), item(), item()]
    const { store, rows } = await loaded(list, {
      bulk: async ({ ids }) => ({
        results: ids.map((id, index) => ({ id, status: index === 0 ? 'conflict' as const : 'ok' as const })),
        counts: countsFor([list[0]!])
      })
    })
    const result = await store.bulk(list.map(i => i.id), 'delete')
    expect(result.failed).toBe(1)
    expect(store.items.value.map(i => i.id)).toEqual([list[0]!.id])
    expect(store.counts.value.all.total).toBe(1)
    expect(rows).toHaveLength(3)
  })

  it('skips unread critical items on bulk delete', async () => {
    const list = [item({ severity: 'critical' }), item()]
    const { store, api } = await loaded(list)
    const result = await store.bulk(list.map(i => i.id), 'delete')
    expect(result).toEqual({ ok: 1, failed: 1 })
    expect(api.bulk).toHaveBeenCalledWith({ ids: [list[1]!.id], action: 'delete' })
  })

  it('splits more than 100 ids into several requests', async () => {
    const list = Array.from({ length: 120 }, () => item())
    const { store, api } = await loaded(list)
    await store.bulk(list.map(i => i.id), 'read')
    expect((api.bulk as ReturnType<typeof vi.fn>).mock.calls.map(call => call[0].ids.length)).toEqual([100, 20])
  })

  it('restores everything when the request fails', async () => {
    const list = [item(), item()]
    const { store } = await loaded(list, { bulk: async () => {
      throw new Error('down')
    } })
    const result = await store.bulk(list.map(i => i.id), 'archive')
    expect(result.ok).toBe(0)
    expect(store.items.value).toHaveLength(2)
    expect(store.counts.value.inbox.unread).toBe(2)
  })

  it('mark all read and archive all read follow the server counts', async () => {
    const list = [item(), item({ read: true, readAt: 'x' }), item()]
    const { store } = await loaded(list)
    await store.markAllRead()
    expect(store.counts.value.inbox.unread).toBe(0)
    await store.archiveAllRead()
    expect(store.counts.value.archived.total).toBe(3)
    expect(store.counts.value.inbox.total).toBe(0)
  })
})

describe('freshness', () => {
  it('announces new items found by the poll without moving the list', async () => {
    const list = [item(), item()]
    const { store, rows } = await loaded(list)
    const before = store.items.value.map(i => i.id)
    rows.unshift(item())
    await store.refreshCounts()
    expect(store.pendingNew.value).toBe(1)
    expect(store.items.value.map(i => i.id)).toEqual(before)
    await store.showNew()
    expect(store.pendingNew.value).toBe(0)
    expect(store.items.value[0]!.id).toBe(rows[0]!.id)
  })

  it('takes counts from another tab, except in the middle of a change', async () => {
    const { store } = await loaded([item()])
    store.receiveCounts(countsFor([item(), item(), item()]))
    expect(store.counts.value.inbox.unread).toBe(3)
  })
})
