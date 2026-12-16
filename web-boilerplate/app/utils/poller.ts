export interface PollerOptions {
  /** Does one refresh. Resolve `true` when it worked and `false` (or throw) when it did not. */
  run: () => Promise<boolean>
  intervalMs: number
  /** The longest wait between two tries while refreshes keep failing. */
  maxBackoffMs?: number
  /** Polling is paused while this is false (a hidden tab). */
  isVisible: () => boolean
  setTimer?: (callback: () => void, ms: number) => unknown
  clearTimer?: (handle: unknown) => void
}

export interface Poller {
  start: () => void
  stop: () => void
  /** Refresh now (after an action, on focus), then carry on with the schedule. Never runs two refreshes at once. */
  refreshNow: () => Promise<void>
  /** Call when the tab becomes visible or gets focus: refreshes at once and resumes the schedule. */
  resume: () => void
  /** Wait before the next scheduled refresh, with the back-off for failures applied. */
  delay: () => number
  readonly failures: number
  readonly running: boolean
}

/**
 * Refreshes something every `intervalMs` while the page is visible. Pauses while hidden, backs off (doubling, up to
 * `maxBackoffMs`) while refreshes fail and goes back to the normal pace after the first success.
 */
export function createPoller(options: PollerOptions): Poller {
  const setTimer = options.setTimer ?? ((callback, ms) => setTimeout(callback, ms))
  const clearTimer = options.clearTimer ?? (handle => clearTimeout(handle as ReturnType<typeof setTimeout>))
  const maxBackoff = options.maxBackoffMs ?? 5 * 60_000
  let handle: unknown
  let scheduled = false
  let started = false
  let failures = 0
  let inFlight: Promise<void> | undefined

  const delay = () => Math.min(options.intervalMs * 2 ** Math.min(failures, 6), Math.max(maxBackoff, options.intervalMs))

  function unschedule() {
    if (scheduled) clearTimer(handle)
    scheduled = false
  }

  function schedule() {
    unschedule()
    if (!started || !options.isVisible()) return
    scheduled = true
    handle = setTimer(() => {
      scheduled = false
      void tick()
    }, delay())
  }

  async function attempt(): Promise<void> {
    try {
      failures = await options.run() ? 0 : failures + 1
    } catch {
      failures += 1
    }
  }

  function execute(): Promise<void> {
    if (!inFlight) {
      inFlight = attempt().finally(() => {
        inFlight = undefined
      })
    }
    return inFlight
  }

  async function tick() {
    // Hidden: do nothing and do not schedule again. `resume()` starts it again.
    if (!started || !options.isVisible()) return
    await execute()
    schedule()
  }

  async function refreshNow() {
    if (!started) return
    unschedule()
    await execute()
    schedule()
  }

  return {
    start() {
      if (started) return
      started = true
      schedule()
    },
    stop() {
      started = false
      unschedule()
    },
    refreshNow,
    resume() {
      if (!started || !options.isVisible()) return
      void refreshNow()
    },
    delay,
    get failures() {
      return failures
    },
    get running() {
      return inFlight !== undefined
    }
  }
}
