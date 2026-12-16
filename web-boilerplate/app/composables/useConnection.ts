/** Whether the system can be reached right now, and whether who is signed in is still unknown because of it. */
export function useConnection() {
  const lost = useState('connection-lost', () => false)
  const signInUnknown = useState('connection-sign-in-unknown', () => false)
  return { lost, signInUnknown }
}

/** Tries again in the background while the connection is lost, and picks up where the person was once it is back. */
export function useReconnect() {
  const { lost, signInUnknown } = useConnection()
  const rpc = useRpc()
  const attempt = ref(0)
  const nextTryIn = ref(0)
  const trying = ref(false)
  let timer: ReturnType<typeof setInterval> | undefined

  async function tryNow(): Promise<void> {
    if (trying.value) return
    trying.value = true
    try {
      await rpc.call('status.get')
    } catch {
      attempt.value += 1
      nextTryIn.value = reconnectDelaySeconds(attempt.value)
      return
    } finally {
      trying.value = false
    }
    lost.value = false
    attempt.value = 0
    if (signInUnknown.value) {
      signInUnknown.value = false
      reloadNuxtApp({ persistState: false })
    }
  }

  function tick() {
    if (!lost.value || trying.value || document.visibilityState !== 'visible') return
    if (nextTryIn.value > 1) nextTryIn.value -= 1
    else void tryNow()
  }

  onMounted(() => {
    nextTryIn.value = reconnectDelaySeconds(0)
    timer = setInterval(tick, 1000)
    window.addEventListener('online', tryNow)
    onBeforeUnmount(() => {
      clearInterval(timer)
      window.removeEventListener('online', tryNow)
    })
  })

  return { nextTryIn, trying, tryNow }
}
