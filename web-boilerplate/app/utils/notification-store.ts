import { computed, reactive, ref } from 'vue'
import type {
  BulkAction, BulkNotificationsResult, NotificationCategory, NotificationCounts, NotificationMutation, NotificationPage,
  NotificationSeverity, NotificationSummary
} from '#shared/types/api'
import { EMPTY_COUNTS } from './notification-meta'

export type Box = 'inbox' | 'archived' | 'all'

export interface NotificationFilters {
  box: Box
  unread: boolean
  category?: NotificationCategory
  severity?: NotificationSeverity
}

export interface ListQuery {
  box: Box
  unread?: boolean
  category?: NotificationCategory
  severity?: NotificationSeverity
  cursor?: string
  limit: number
}

export interface NotificationApi {
  list: (query: ListQuery) => Promise<NotificationPage>
  counts: () => Promise<NotificationCounts>
  patch: (input: { id: string, read?: boolean, archived?: boolean }) => Promise<NotificationMutation>
  remove: (id: string) => Promise<NotificationMutation>
  bulk: (input: { ids: string[], action: BulkAction }) => Promise<BulkNotificationsResult>
  readAll: (category?: NotificationCategory) => Promise<NotificationMutation>
  archiveRead: () => Promise<NotificationMutation>
}

export interface NotificationStoreOptions {
  api: NotificationApi
  pageSize?: number
  now?: () => string
  onError?: (error: unknown) => void
  onCounts?: (counts: NotificationCounts) => void
}

const BULK_CHUNK = 100

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

export function contribution(item: NotificationSummary | null): NotificationCounts {
  const counts = clone(EMPTY_COUNTS)
  if (!item) return counts
  const archived = item.archivedAt !== null
  const unread = !archived && !item.read
  counts.all.total = 1
  if (archived) counts.archived.total = 1
  else counts.inbox.total = 1
  if (unread) {
    counts.inbox.unread = 1
    counts.all.unread = 1
    counts.inbox.bySeverity[item.severity] = 1
    counts.inbox.byCategory[item.category] = 1
  }
  return counts
}

type Tree = number | { [key: string]: Tree }

function combine(base: Tree, was: Tree, now: Tree): Tree {
  if (typeof base === 'number') return Math.max(0, base - (was as number) + (now as number))
  return Object.fromEntries(Object.keys(base).map(key => [key, combine(base[key]!, (was as Record<string, Tree>)[key]!, (now as Record<string, Tree>)[key]!)]))
}

export function shiftCounts(base: NotificationCounts, before: NotificationSummary | null, after: NotificationSummary | null): NotificationCounts {
  return combine(base as unknown as Tree, contribution(before) as unknown as Tree, contribution(after) as unknown as Tree) as unknown as NotificationCounts
}

export function matchesFilters(item: NotificationSummary, filters: NotificationFilters): boolean {
  const archived = item.archivedAt !== null
  if (filters.box === 'inbox' && archived) return false
  if (filters.box === 'archived' && !archived) return false
  if (filters.unread && (item.read || archived)) return false
  if (filters.category && item.category !== filters.category) return false
  if (filters.severity && item.severity !== filters.severity) return false
  return true
}

export function canDelete(item: NotificationSummary): boolean {
  return !(item.severity === 'critical' && !item.read)
}

function byNewest(a: NotificationSummary, b: NotificationSummary): number {
  return a.createdAt === b.createdAt ? (a.id < b.id ? 1 : -1) : (a.createdAt < b.createdAt ? 1 : -1)
}

export function createNotificationStore(options: NotificationStoreOptions) {
  const { api } = options
  const pageSize = options.pageSize ?? 30
  const now = options.now ?? (() => new Date().toISOString())

  const filters = reactive<NotificationFilters>({ box: 'inbox', unread: false })
  const items = ref<NotificationSummary[]>([])
  const counts = ref<NotificationCounts>(clone(EMPTY_COUNTS))
  const nextCursor = ref<string | null>(null)
  const loading = ref(false)
  const loadingMore = ref(false)
  const loaded = ref(false)
  const error = ref<unknown>(null)
  const pendingNew = ref(0)
  const countsReady = ref(false)

  let generation = 0
  let countsSeq = 0
  let inflight = 0
  let knownTotal: number | null = null

  const hasMore = computed(() => nextCursor.value !== null)
  const indexById = computed(() => new Map(items.value.map((item, index) => [item.id, index])))

  function query(cursor?: string): ListQuery {
    return {
      box: filters.box,
      ...(filters.unread ? { unread: true } : {}),
      ...(filters.category ? { category: filters.category } : {}),
      ...(filters.severity ? { severity: filters.severity } : {}),
      ...(cursor ? { cursor } : {}),
      limit: pageSize
    }
  }

  function acceptCounts(next: NotificationCounts, authoritative: boolean) {
    counts.value = clone(next)
    countsReady.value = true
    if (authoritative || knownTotal === null) {
      knownTotal = next.all.total
      if (authoritative) pendingNew.value = 0
    }
    options.onCounts?.(counts.value)
  }

  function adopt(mutationCounts: NotificationCounts) {
    countsSeq++
    acceptCounts(mutationCounts, true)
  }

  async function load(): Promise<void> {
    const mine = ++generation
    loading.value = true
    error.value = null
    try {
      const page = await api.list(query())
      if (mine !== generation) return
      items.value = page.items
      nextCursor.value = page.nextCursor
      loaded.value = true
      pendingNew.value = 0
      if (knownTotal !== null && countsReady.value) knownTotal = counts.value.all.total
    } catch (e) {
      if (mine !== generation) return
      error.value = e
      options.onError?.(e)
    } finally {
      if (mine === generation) loading.value = false
    }
  }

  async function loadMore(): Promise<void> {
    if (loadingMore.value || loading.value || nextCursor.value === null) return
    const mine = generation
    const cursor = nextCursor.value
    loadingMore.value = true
    try {
      const page = await api.list(query(cursor))
      if (mine !== generation) return
      const seen = new Set(items.value.map(item => item.id))
      items.value = [...items.value, ...page.items.filter(item => !seen.has(item.id))]
      nextCursor.value = page.nextCursor
    } catch (e) {
      if (mine === generation) options.onError?.(e)
    } finally {
      if (mine === generation) loadingMore.value = false
    }
  }

  async function refreshCounts(): Promise<NotificationCounts | null> {
    const seq = ++countsSeq
    try {
      const next = await api.counts()
      if (seq !== countsSeq || inflight > 0) return counts.value
      const previous = knownTotal
      acceptCounts(next, false)
      if (previous !== null && next.all.total > previous) pendingNew.value = next.all.total - previous
      else if (previous !== null && next.all.total < previous) knownTotal = next.all.total
      return next
    } catch (e) {
      options.onError?.(e)
      return null
    }
  }

  async function setFilters(next: Partial<NotificationFilters>): Promise<void> {
    Object.assign(filters, next)
    await load()
  }

  async function showNew(): Promise<void> {
    await Promise.all([load(), refreshCounts()])
    pendingNew.value = 0
    knownTotal = counts.value.all.total
  }

  function snapshot() {
    return { items: clone(items.value), counts: clone(counts.value), cursor: nextCursor.value }
  }

  function restore(saved: ReturnType<typeof snapshot>) {
    items.value = saved.items
    counts.value = saved.counts
    nextCursor.value = saved.cursor
    options.onCounts?.(counts.value)
  }

  function apply(ids: readonly string[], change: (item: NotificationSummary) => NotificationSummary | null): void {
    const targets = new Set(ids)
    let running = counts.value
    const nextItems: NotificationSummary[] = []
    for (const item of items.value) {
      if (!targets.has(item.id)) {
        nextItems.push(item)
        continue
      }
      const changed = change(item)
      running = shiftCounts(running, item, changed)
      if (changed && matchesFilters(changed, filters)) nextItems.push(changed)
    }
    items.value = nextItems
    counts.value = running
    options.onCounts?.(counts.value)
  }

  async function mutate<T>(optimistic: () => void, request: () => Promise<T>, reconcile: (result: T, saved: ReturnType<typeof snapshot>) => void): Promise<T | null> {
    const saved = snapshot()
    optimistic()
    inflight++
    countsSeq++
    try {
      const result = await request()
      reconcile(result, saved)
      return result
    } catch (e) {
      restore(saved)
      options.onError?.(e)
      return null
    } finally {
      inflight--
    }
  }

  const readPatch = (read: boolean) => (item: NotificationSummary): NotificationSummary =>
    item.archivedAt !== null ? item : { ...item, read, readAt: read ? (item.readAt ?? now()) : null }

  const archivePatch = (item: NotificationSummary): NotificationSummary => ({ ...item, read: true, readAt: item.readAt ?? now(), archivedAt: item.archivedAt ?? now() })
  const unarchivePatch = (item: NotificationSummary): NotificationSummary => ({ ...item, archivedAt: null })

  async function setRead(id: string, read: boolean): Promise<void> {
    await mutate(
      () => apply([id], readPatch(read)),
      () => api.patch({ id, read }),
      result => adopt(result.counts)
    )
  }

  async function setArchived(id: string, archived: boolean): Promise<void> {
    await mutate(
      () => apply([id], archived ? archivePatch : unarchivePatch),
      () => api.patch({ id, archived }),
      result => adopt(result.counts)
    )
  }

  async function remove(id: string): Promise<boolean> {
    const item = items.value.find(entry => entry.id === id)
    if (item && !canDelete(item)) return false
    const result = await mutate(
      () => apply([id], () => null),
      () => api.remove(id),
      result => adopt(result.counts)
    )
    return result !== null
  }

  function chunks<T>(list: readonly T[]): T[][] {
    const out: T[][] = []
    for (let i = 0; i < list.length; i += BULK_CHUNK) out.push(list.slice(i, i + BULK_CHUNK))
    return out
  }

  async function bulk(ids: readonly string[], action: BulkAction): Promise<{ ok: number, failed: number }> {
    const unique = [...new Set(ids)]
    const targets = action === 'delete'
      ? unique.filter((id) => {
          const item = items.value.find(entry => entry.id === id)
          return !item || canDelete(item)
        })
      : unique
    const skipped = unique.length - targets.length
    if (targets.length === 0) return { ok: 0, failed: skipped }
    const change = (item: NotificationSummary): NotificationSummary | null => {
      if (action === 'read') return readPatch(true)(item)
      if (action === 'unread') return readPatch(false)(item)
      if (action === 'archive') return archivePatch(item)
      if (action === 'unarchive') return unarchivePatch(item)
      return null
    }
    let ok = 0
    let failed = skipped
    const saved = snapshot()
    const originals = new Map(saved.items.map(item => [item.id, item]))
    apply(targets, change)
    inflight++
    countsSeq++
    try {
      let last: NotificationCounts | undefined
      const rejected = new Set<string>()
      for (const part of chunks(targets)) {
        const result = await api.bulk({ ids: part, action })
        last = result.counts
        for (const entry of result.results) {
          if (entry.status === 'ok') ok++
          else {
            failed++
            rejected.add(entry.id)
          }
        }
      }
      if (rejected.size > 0) {
        const back = [...rejected].map(id => originals.get(id)).filter((item): item is NotificationSummary => !!item && matchesFilters(item, filters))
        const present = new Set(items.value.map(item => item.id))
        items.value = [...items.value, ...back.filter(item => !present.has(item.id))].sort(byNewest)
      }
      if (last) adopt(last)
    } catch (e) {
      restore(saved)
      options.onError?.(e)
      return { ok: 0, failed: targets.length + skipped }
    } finally {
      inflight--
    }
    return { ok, failed }
  }

  async function markAllRead(category?: NotificationCategory): Promise<void> {
    await mutate(
      () => apply(items.value.filter(item => !category || item.category === category).map(item => item.id), readPatch(true)),
      () => api.readAll(category),
      result => adopt(result.counts)
    )
    if (filters.unread) await load()
  }

  async function archiveAllRead(): Promise<void> {
    await mutate(
      () => apply(items.value.filter(item => item.read && item.archivedAt === null).map(item => item.id), archivePatch),
      () => api.archiveRead(),
      result => adopt(result.counts)
    )
  }

  function seed(page: NotificationPage, initial: NotificationCounts) {
    items.value = page.items
    nextCursor.value = page.nextCursor
    loaded.value = true
    acceptCounts(initial, true)
  }

  function receiveCounts(external: NotificationCounts) {
    if (inflight > 0) return
    countsSeq++
    acceptCounts(external, false)
    knownTotal = external.all.total
  }

  return {
    filters, items, counts, nextCursor, loading, loadingMore, loaded, error, pendingNew, hasMore, indexById, countsReady,
    load, loadMore, refreshCounts, setFilters, showNew, seed, setRead, setArchived, remove, bulk, markAllRead, archiveAllRead, receiveCounts
  }
}

export type NotificationStore = ReturnType<typeof createNotificationStore>
