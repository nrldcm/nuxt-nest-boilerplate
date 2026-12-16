import { createHeartbeat, type Heartbeat } from '~/utils/session-heartbeat'

const INPUT_EVENTS = ['pointerdown', 'pointermove', 'keydown', 'touchstart', 'wheel', 'scroll'] as const

/**
 * Tells the API that this browser is still here, so "Active sessions" can show Active now, Idle or Offline.
 * Mount it once, high in the app (app.vue). It never shows an error, never signs anybody out and stops at sign-out.
 */
export function useSessionHeartbeat() {
  if (import.meta.server) return
  const { loggedIn } = useAuth()
  const rpc = useRpc()
  let heartbeat: Heartbeat | undefined

  function store() {
    try {
      return window.localStorage
    } catch {
      return null
    }
  }

  async function send(active: boolean): Promise<void> {
    // A failed heartbeat is not worth an error message: it only makes the next one wait longer.
    await rpc.call('sessions.heartbeat', { active })
  }

  const onInput = () => heartbeat?.noteInput()
  const onVisibility = () => heartbeat?.visibilityChanged()

  onMounted(() => {
    heartbeat = createHeartbeat({ send, isVisible: () => document.visibilityState === 'visible', store: store() })
    for (const name of INPUT_EVENTS) window.addEventListener(name, onInput, { passive: true, capture: true })
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('focus', onVisibility)
    window.addEventListener('online', onVisibility)
    watch(loggedIn, (signedIn) => {
      if (signedIn) {
        heartbeat?.noteInput()
        heartbeat?.start()
      } else {
        heartbeat?.stop()
      }
    }, { immediate: true })
  })

  onBeforeUnmount(() => {
    heartbeat?.stop()
    for (const name of INPUT_EVENTS) window.removeEventListener(name, onInput, { capture: true })
    document.removeEventListener('visibilitychange', onVisibility)
    window.removeEventListener('focus', onVisibility)
    window.removeEventListener('online', onVisibility)
  })
}
