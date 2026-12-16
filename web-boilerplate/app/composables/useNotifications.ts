import { createNotificationStore, type NotificationApi, type NotificationStore } from '~/utils/notification-store'

const stores = new WeakMap<object, NotificationStore>()

export function useNotifications(): NotificationStore {
  const nuxtApp = useNuxtApp()
  const existing = stores.get(nuxtApp)
  if (existing) return existing

  const rpc = useRpc()
  const notify = useNotify()
  const api: NotificationApi = {
    list: query => rpc.call('notifications.list', query),
    counts: () => rpc.call('notifications.counts'),
    patch: input => rpc.call('notifications.patch', input),
    remove: id => rpc.call('notifications.remove', { id }),
    bulk: input => rpc.call('notifications.bulk', input),
    readAll: category => rpc.call('notifications.readAll', category ? { category } : {}),
    archiveRead: () => rpc.call('notifications.archiveRead')
  }
  const store = createNotificationStore({
    api,
    onError: (error) => {
      if (import.meta.client && !isSessionError(error)) notify.error(error, 'Could not update notifications')
    }
  })
  stores.set(nuxtApp, store)
  return store
}

const POLL_MS = 30_000
const MAX_BACKOFF_MS = 5 * 60_000
const CHANNEL = 'notification-counts'

export function useNotificationSync() {
  const store = useNotifications()
  const { loggedIn } = useAuth()
  let timer: ReturnType<typeof setTimeout> | undefined
  let failures = 0
  let channel: BroadcastChannel | undefined
  let lastShared = ''
  let stopped = false

  async function tick(): Promise<void> {
    if (!loggedIn.value) return
    const result = await store.refreshCounts()
    failures = result ? 0 : failures + 1
  }

  function schedule() {
    if (stopped) return
    clearTimeout(timer)
    timer = setTimeout(async () => {
      if (document.visibilityState === 'visible') await tick()
      schedule()
    }, Math.min(POLL_MS * 2 ** Math.min(failures, 4), MAX_BACKOFF_MS))
  }

  function refreshSoon() {
    if (document.visibilityState === 'visible') void tick()
  }

  onMounted(() => {
    stopped = false
    void tick()
    schedule()
    document.addEventListener('visibilitychange', refreshSoon)
    window.addEventListener('focus', refreshSoon)
    window.addEventListener('online', refreshSoon)
    if ('BroadcastChannel' in window) {
      channel = new BroadcastChannel(CHANNEL)
      channel.onmessage = (event: MessageEvent<string>) => {
        lastShared = event.data
        try {
          store.receiveCounts(JSON.parse(event.data))
        } catch {
          lastShared = ''
        }
      }
    }
  })

  watch(() => store.counts.value, (counts) => {
    const text = JSON.stringify(counts)
    if (!channel || text === lastShared || !store.countsReady.value) return
    lastShared = text
    channel.postMessage(text)
  }, { deep: true })

  onBeforeUnmount(() => {
    stopped = true
    clearTimeout(timer)
    document.removeEventListener('visibilitychange', refreshSoon)
    window.removeEventListener('focus', refreshSoon)
    window.removeEventListener('online', refreshSoon)
    channel?.close()
  })
}
