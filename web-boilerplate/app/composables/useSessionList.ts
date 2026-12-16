import type { SessionListView } from '~/utils/session-list'
import { createSessionList } from '~/utils/session-list'
import { createPoller } from '~/utils/poller'

export const SESSION_POLL_MS = 15_000
const TICK_MS = 15_000

/**
 * The sessions of the signed-in person, or of one user for an administrator, kept fresh while the page is visible.
 *
 * - Polls about every 15 seconds while the tab is visible, pauses while hidden, refreshes on focus and after every
 *   action, and waits longer after failures (the last list stays on screen and says it could not refresh).
 * - `now` is the server's clock: relative times and statuses are worked out against it, so a wrong computer clock never
 *   shows a wrong status. It moves on every 15 seconds without refetching.
 */
export function useSessionList(userId?: MaybeRefOrGetter<string>) {
  const rpc = useRpc()

  const list = createSessionList({
    api: {
      list: (query) => {
        const paging = { ...(query.include ? { include: query.include } : {}), ...(query.cursor ? { cursor: query.cursor } : {}) }
        const id = userId === undefined ? undefined : toValue(userId)
        return id ? rpc.call('users.sessions', { id, ...paging }) : rpc.call('sessions.list', paging)
      }
    }
  })

  const clientNow = ref(Date.now())
  const view = shallowRef<SessionListView>(list.view())
  const now = computed(() => clientNow.value + view.value.offset)

  function sync() {
    view.value = list.view()
    clientNow.value = Date.now()
  }

  const poller = createPoller({
    intervalMs: SESSION_POLL_MS,
    isVisible: () => document.visibilityState === 'visible',
    run: async () => {
      const pending = list.refresh()
      sync()
      const ok = await pending
      sync()
      return ok
    }
  })

  /** Loads the list again now: after an action, on "Try again" and when something else changed. */
  async function reload(): Promise<void> {
    await poller.refreshNow()
  }

  async function setIncludeEnded(value: boolean): Promise<void> {
    list.setIncludeEnded(value)
    sync()
    await poller.refreshNow()
  }

  async function loadMore(): Promise<void> {
    const pending = list.loadMore()
    sync()
    await pending
    sync()
  }

  const onVisible = () => {
    if (document.visibilityState === 'visible') {
      clientNow.value = Date.now()
      poller.resume()
    }
  }
  let ticker: ReturnType<typeof setInterval> | undefined

  onMounted(() => {
    poller.start()
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('focus', onVisible)
    window.addEventListener('online', onVisible)
    ticker = setInterval(() => {
      if (document.visibilityState === 'visible') clientNow.value = Date.now()
    }, TICK_MS)
    void poller.refreshNow()
  })

  onBeforeUnmount(() => {
    poller.stop()
    list.dispose()
    clearInterval(ticker)
    document.removeEventListener('visibilitychange', onVisible)
    window.removeEventListener('focus', onVisible)
    window.removeEventListener('online', onVisible)
  })

  if (userId !== undefined) {
    watch(() => toValue(userId), () => {
      list.reset()
      sync()
      void poller.refreshNow()
    })
  }

  return { view, now, reload, loadMore, setIncludeEnded, poller }
}
