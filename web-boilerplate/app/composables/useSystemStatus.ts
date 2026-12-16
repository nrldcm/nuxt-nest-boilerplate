import type { SystemStatus } from '#shared/types/api'

const POLL_MS = 30_000
const MAX_BACKOFF_MS = 5 * 60_000

export function useSystemStatus() {
  const status = useState<SystemStatus | null>('system-status', () => null)
  const blockedByApi = useState('maintenance-blocked', () => false)
  const failures = useState('system-status-failures', () => 0)
  const rpc = useRpc()

  async function refresh(): Promise<void> {
    try {
      status.value = await rpc.call('status.get')
      failures.value = 0
      if (!status.value.maintenance.active) blockedByApi.value = false
    } catch {
      failures.value += 1
    }
  }

  const maintenance = computed(() => status.value?.maintenance ?? null)
  const upcoming = computed(() => status.value?.upcoming ?? [])
  const enabled = (key: string) => featureEnabled(status.value, key)
  const message = (key: string) => featureMessage(status.value, key)

  return { status, maintenance, upcoming, blockedByApi, failures, refresh, enabled, message, pollMs: POLL_MS, maxBackoffMs: MAX_BACKOFF_MS }
}

export function useFeature(key: string) {
  const { status } = useSystemStatus()
  return {
    enabled: computed(() => featureEnabled(status.value, key)),
    message: computed(() => featureMessage(status.value, key))
  }
}

export function useStatusPolling() {
  const { refresh, failures, pollMs, maxBackoffMs } = useSystemStatus()
  let timer: ReturnType<typeof setTimeout> | undefined
  let stopped = false

  const delay = () => Math.min(pollMs * 2 ** Math.min(failures.value, 4), maxBackoffMs)

  function schedule() {
    if (stopped) return
    timer = setTimeout(async () => {
      if (document.visibilityState === 'visible') await refresh()
      schedule()
    }, delay())
  }

  onMounted(() => {
    stopped = false
    schedule()
    const onVisible = () => {
      if (document.visibilityState === 'visible') void refresh()
    }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('online', onVisible)
    onBeforeUnmount(() => {
      stopped = true
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('online', onVisible)
    })
  })
}
