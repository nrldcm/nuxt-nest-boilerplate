import type { Session, SessionList } from '#shared/types/api'
import { clockOffset, currentFirst, isEnded, mergePages } from './session-view'

export interface SessionListQuery {
  include?: 'ended'
  cursor?: string
}

export interface SessionListApi {
  list: (query: SessionListQuery) => Promise<SessionList>
}

export interface SessionListView {
  /** Sessions that are still signed in, the current one first. */
  open: Session[]
  /** Sessions that ended (signed out, revoked, expired), newest first. Only filled while `includeEnded` is on. */
  ended: Session[]
  nextCursor: string | null
  /** Server clock minus this computer's clock, in milliseconds. */
  offset: number
  /** Nothing has arrived yet and nothing has failed yet. */
  loading: boolean
  loadingMore: boolean
  /** The first load failed: there is no list to show. */
  error: unknown
  /** A later refresh failed: the last list stays on screen. */
  refreshFailed: boolean
  moreFailed: boolean
  includeEnded: boolean
}

export interface SessionListModel {
  refresh: () => Promise<boolean>
  loadMore: () => Promise<boolean>
  setIncludeEnded: (value: boolean) => void
  reset: () => void
  dispose: () => void
  view: () => SessionListView
}

/**
 * The list of sessions behind the Sessions screen, without any framework: the first page is replaced on every refresh,
 * pages loaded with "Show more" stay and are never repeated, and an answer that arrives after the list was switched,
 * reset or disposed is dropped.
 */
export function createSessionList(options: { api: SessionListApi, clock?: () => number }): SessionListModel {
  const clock = options.clock ?? Date.now
  let first: Session[] = []
  let more: Session[] = []
  let nextCursor: string | null = null
  let offset = 0
  let loaded = false
  let error: unknown = null
  let refreshFailed = false
  let moreFailed = false
  let loadingMore = false
  let includeEnded = false
  let generation = 0
  let disposed = false

  function query(cursor?: string): SessionListQuery {
    return { ...(includeEnded ? { include: 'ended' as const } : {}), ...(cursor ? { cursor } : {}) }
  }

  async function refresh(): Promise<boolean> {
    const mine = generation
    if (!loaded) error = null
    try {
      const page = await options.api.list(query())
      // The list was switched while this answer was on its way: it is for the old view, so ask again for the new one.
      if (mine !== generation) return disposed ? true : refresh()
      first = page.items
      offset = clockOffset(page.serverTime, clock())
      if (more.length === 0) nextCursor = includeEnded ? page.nextCursor : null
      loaded = true
      error = null
      refreshFailed = false
      return true
    } catch (caught) {
      if (mine !== generation) return disposed ? true : refresh()
      if (loaded) refreshFailed = true
      else error = caught
      return false
    }
  }

  async function loadMore(): Promise<boolean> {
    if (!nextCursor || loadingMore || !includeEnded) return true
    const mine = generation
    loadingMore = true
    moreFailed = false
    try {
      const page = await options.api.list(query(nextCursor))
      if (mine !== generation) return true
      more = mergePages(more, page.items)
      nextCursor = page.nextCursor
      return true
    } catch {
      if (mine === generation) moreFailed = true
      return false
    } finally {
      if (mine === generation) loadingMore = false
    }
  }

  function reset() {
    generation += 1
    first = []
    more = []
    nextCursor = null
    offset = 0
    loaded = false
    error = null
    refreshFailed = false
    moreFailed = false
    loadingMore = false
  }

  return {
    refresh,
    loadMore,
    setIncludeEnded(value) {
      if (value === includeEnded) return
      includeEnded = value
      generation += 1
      loadingMore = false
      moreFailed = false
      more = []
      nextCursor = null
      // Without ended sessions there is nothing to hide until the next answer: drop them now.
      if (!value) first = first.filter(session => !isEnded(session))
    },
    reset,
    dispose() {
      disposed = true
      generation += 1
    },
    view() {
      const merged = mergePages(first, more)
      return {
        open: currentFirst(merged.filter(session => !isEnded(session))),
        ended: merged.filter(isEnded),
        nextCursor,
        offset,
        loading: !loaded && error === null,
        loadingMore,
        error,
        refreshFailed,
        moreFailed,
        includeEnded
      }
    }
  }
}
