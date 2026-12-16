import type { PendingApproval } from '#shared/types/identity-spec'
import { createPoller, type Poller } from '~/utils/poller'
import { APPROVAL_POLL_MS, currentApproval, liveApprovals, serverOffset } from '~/utils/approval-prompt'

/**
 * Looks for sign-ins that wait for an answer on this device, only while the tab is visible and the person is signed in.
 * It never shows an error: a check that fails only makes the next one wait longer, and nothing runs while the
 * connection is known to be lost. Mount it once, in the prompt component.
 */
export function useApprovalPrompt() {
  const { loggedIn } = useAuth()
  const { lost } = useConnection()
  const rpc = useRpc()

  const items = ref<PendingApproval[]>([])
  const offset = ref(0)
  const now = ref(Date.now())
  let poller: Poller | undefined
  let clock: ReturnType<typeof setInterval> | undefined
  /** Bumped when the person signs out, so an answer that was still on its way is dropped. */
  let epoch = 0

  /** With several sign-ins waiting at once, the one the person is looking at, so each keeps its own number and code. */
  const chosenId = ref<string | null>(null)
  const live = computed(() => liveApprovals(items.value, offset.value, now.value))
  const current = computed(() => currentApproval(items.value, offset.value, now.value, chosenId.value))
  const position = computed(() => current.value ? live.value.findIndex(item => item.id === current.value!.id) : -1)

  function show(step: -1 | 1) {
    const next = live.value[position.value + step]
    if (next) chosenId.value = next.id
  }

  async function run(): Promise<boolean> {
    if (lost.value) return false
    const mine = epoch
    try {
      const result = await rpc.call('approvals.pending')
      if (mine !== epoch) return true
      offset.value = serverOffset(result.serverTime, Date.now())
      items.value = result.items
      return true
    } catch {
      return false
    }
  }

  const visible = () => document.visibilityState === 'visible'
  const wake = () => poller?.resume()

  function begin() {
    poller ??= createPoller({ run, intervalMs: APPROVAL_POLL_MS, maxBackoffMs: 30_000, isVisible: visible })
    poller.start()
    poller.resume()
    clock ??= setInterval(() => {
      now.value = Date.now()
    }, 1000)
  }

  function end() {
    epoch += 1
    poller?.stop()
    if (clock) clearInterval(clock)
    clock = undefined
    items.value = []
  }

  /** After an answer: drop the request at once and ask again, in case another one is waiting. */
  function answered(id: string) {
    items.value = items.value.filter(item => item.id !== id)
    void poller?.refreshNow()
  }

  onMounted(() => {
    document.addEventListener('visibilitychange', wake)
    window.addEventListener('focus', wake)
    window.addEventListener('online', wake)
    watch(loggedIn, (signedIn) => {
      if (signedIn) begin()
      else end()
    }, { immediate: true })
    watch(lost, (isLost) => {
      if (!isLost && loggedIn.value) wake()
    })
  })

  onBeforeUnmount(() => {
    document.removeEventListener('visibilitychange', wake)
    window.removeEventListener('focus', wake)
    window.removeEventListener('online', wake)
    end()
  })

  return { current, answered, offset, live, position, show }
}
