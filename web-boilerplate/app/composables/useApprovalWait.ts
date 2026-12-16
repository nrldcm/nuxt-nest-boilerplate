import type { ApprovalProgress } from '#shared/types/identity-spec'

export type ApprovalWaitState = 'idle' | 'starting' | 'waiting' | 'denied' | 'blocked' | 'expired' | 'failed'

export interface ApprovalWaitOptions {
  /** Read at every check, so ticking the "trust this device" box while waiting still counts. */
  rememberDevice: () => boolean
  onFinished: (result: Extract<ApprovalProgress, { status: 'authenticated' | 'stepped_up' }>) => void
  /** The half-finished sign-in is gone (timed out, or finished some other way). */
  onSessionLost: () => void
  intervalMs?: number
}

const MAX_WAIT_MS = 30_000
const GIVE_UP_AFTER = 5

/**
 * The waiting screen of "Approve on another device": asks for the request, then checks every 2 seconds whether the other
 * device answered. It pauses while the tab is hidden or the connection is lost, backs off while checks fail, and never
 * shows an error for a check that did not get through.
 */
export function useApprovalWait(options: ApprovalWaitOptions) {
  const rpc = useRpc()
  const { lost } = useConnection()
  const interval = options.intervalMs ?? 2000

  const state = ref<ApprovalWaitState>('idle')
  const number = ref<number | null>(null)
  const problem = ref('')
  const left = useCooldown()

  let timer: ReturnType<typeof setTimeout> | undefined
  let generation = 0
  let failures = 0
  let checking = false

  function unschedule() {
    if (timer !== undefined) clearTimeout(timer)
    timer = undefined
  }

  function schedule(ms?: number) {
    unschedule()
    if (state.value !== 'waiting') return
    timer = setTimeout(() => void check(), ms ?? Math.min(interval * 2 ** Math.min(failures, 4), MAX_WAIT_MS))
  }

  function finish(next: 'denied' | 'blocked' | 'expired' | 'failed') {
    state.value = next
    left.stop()
    unschedule()
  }

  async function check() {
    unschedule()
    if (state.value !== 'waiting' || checking) return
    if (document.visibilityState !== 'visible' || lost.value) {
      schedule(5000)
      return
    }
    const mine = generation
    checking = true
    try {
      const result = await rpc.call('auth.approveStatus', options.rememberDevice() ? { rememberDevice: true } : {})
      if (mine !== generation) return
      failures = 0
      if (result.status === 'pending') {
        schedule()
      } else if (result.status === 'authenticated' || result.status === 'stepped_up') {
        stop()
        options.onFinished(result)
      } else {
        finish(result.status)
      }
    } catch (error) {
      if (mine !== generation) return
      const info = describeError(error)
      if (info.status === 401 || info.errorCode === 'mfa_session_expired') {
        stop()
        options.onSessionLost()
        return
      }
      failures += 1
      if (failures >= GIVE_UP_AFTER && !isConnectionError(error)) {
        problem.value = info.message
        finish('failed')
        return
      }
      schedule()
    } finally {
      checking = false
    }
  }

  async function start() {
    const mine = ++generation
    unschedule()
    failures = 0
    problem.value = ''
    number.value = null
    state.value = 'starting'
    try {
      const started = await rpc.call('auth.approveStart')
      if (mine !== generation) return
      number.value = started.number
      left.start(started.expiresInSeconds)
      state.value = 'waiting'
      schedule(interval)
    } catch (error) {
      if (mine !== generation) return
      const result = classifyMfaError(error)
      if (result.kind === 'session') {
        stop()
        options.onSessionLost()
        return
      }
      problem.value = result.message
      finish('failed')
    }
  }

  function stop() {
    generation += 1
    unschedule()
    left.stop()
    state.value = 'idle'
    number.value = null
    checking = false
  }

  // A request that ran out here needs no answer from the server.
  watch(left.remaining, (seconds) => {
    if (seconds === 0 && state.value === 'waiting' && number.value !== null) finish('expired')
  })

  function visibilityChanged() {
    if (state.value === 'waiting' && document.visibilityState === 'visible') void check()
  }

  onMounted(() => document.addEventListener('visibilitychange', visibilityChanged))
  onBeforeUnmount(() => {
    document.removeEventListener('visibilitychange', visibilityChanged)
    stop()
  })

  return { state, number, problem, secondsLeft: left.remaining, start, stop }
}
