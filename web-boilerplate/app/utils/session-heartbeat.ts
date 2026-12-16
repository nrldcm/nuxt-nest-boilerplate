/** How often a visible tab reports that the person is still there. */
export const HEARTBEAT_INTERVAL_MS = 30_000
/** Input within this long counts as "active"; after that the heartbeat says the person is idle. */
export const HEARTBEAT_ACTIVE_WINDOW_MS = 2 * 60_000
/** Failures wait longer and longer between two heartbeats, up to this. */
export const HEARTBEAT_MAX_BACKOFF_MS = 5 * 60_000
/** A tab sends only when no tab has sent for this long, so several tabs share one sender. */
const SHARED_GAP_MS = HEARTBEAT_INTERVAL_MS - 5_000
/** Writes of the last input time to the shared storage are at most this often. */
const INPUT_SHARE_MS = 5_000
const BEAT_KEY = 'session-heartbeat:beat'
const INPUT_KEY = 'session-heartbeat:input'

export interface SharedStore {
  getItem: (key: string) => string | null
  setItem: (key: string, value: string) => void
}

export interface HeartbeatOptions {
  /** Sends one heartbeat. Must never show an error or sign anybody out; a thrown error only slows the next beat down. */
  send: (active: boolean) => Promise<unknown>
  isVisible: () => boolean
  now?: () => number
  /** Shared by every tab of this browser (localStorage). Without it each tab sends for itself. */
  store?: SharedStore | null
  tabId?: string
  setTimer?: (callback: () => void, ms: number) => unknown
  clearTimer?: (handle: unknown) => void
  intervalMs?: number
  activeWindowMs?: number
}

export interface Heartbeat {
  start: () => void
  stop: () => void
  /** Real input from the person (pointer, key, touch, scroll). */
  noteInput: () => void
  /** The tab was shown, hidden or focused. */
  visibilityChanged: () => void
  readonly running: boolean
}

function readNumber(store: SharedStore | null | undefined, key: string): number {
  try {
    const value = Number(store?.getItem(key))
    return Number.isFinite(value) ? value : 0
  } catch {
    return 0
  }
}

function readBeat(store: SharedStore | null | undefined): { at: number, tab: string } | null {
  try {
    const raw = store?.getItem(BEAT_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as { at?: unknown, tab?: unknown }
    return typeof parsed.at === 'number' && typeof parsed.tab === 'string' ? { at: parsed.at, tab: parsed.tab } : null
  } catch {
    return null
  }
}

function write(store: SharedStore | null | undefined, key: string, value: string): void {
  try {
    store?.setItem(key, value)
  } catch {
    // Storage full or blocked: this tab simply sends for itself.
  }
}

/**
 * The one sender of "I am still here" for the whole app.
 *
 * - Sends only while the tab is visible, every `intervalMs`, and once when the tab is shown again.
 * - `active` is true when there was real input in the last `activeWindowMs` in any tab of this browser.
 * - With several tabs, whichever tab finds that nobody has sent for a while claims the next beat and the others skip it.
 * - Failures back off (double each time, up to 5 minutes) and are never reported; `stop()` ends everything,
 *   including the answer of a beat that is still on its way.
 */
export function createHeartbeat(options: HeartbeatOptions): Heartbeat {
  const now = options.now ?? Date.now
  const interval = options.intervalMs ?? HEARTBEAT_INTERVAL_MS
  const activeWindow = options.activeWindowMs ?? HEARTBEAT_ACTIVE_WINDOW_MS
  const tab = options.tabId ?? Math.random().toString(36).slice(2)
  const setTimer = options.setTimer ?? ((callback, ms) => setTimeout(callback, ms))
  const clearTimer = options.clearTimer ?? (handle => clearTimeout(handle as ReturnType<typeof setTimeout>))
  const store = options.store ?? null

  let running = false
  let handle: unknown
  let scheduled = false
  let failures = 0
  let lastInput = 0
  let lastShared = 0
  let sending = false
  let generation = 0

  const delay = () => Math.min(interval * 2 ** Math.min(failures, 6), Math.max(HEARTBEAT_MAX_BACKOFF_MS, interval))

  function unschedule() {
    if (scheduled) clearTimer(handle)
    scheduled = false
  }

  function schedule() {
    unschedule()
    if (!running || !options.isVisible()) return
    scheduled = true
    handle = setTimer(() => {
      scheduled = false
      void beat()
    }, delay())
  }

  function activeNow(): boolean {
    const latest = Math.max(lastInput, readNumber(store, INPUT_KEY))
    return latest > 0 && now() - latest < activeWindow
  }

  /** True when this tab may send: nobody sent recently, or this tab was the last to send. */
  function claim(): boolean {
    if (!store) return true
    const current = now()
    const last = readBeat(store)
    if (last && last.tab !== tab && current >= last.at && current - last.at < SHARED_GAP_MS) return false
    write(store, BEAT_KEY, JSON.stringify({ at: current, tab }))
    // Nothing to read back means the storage is blocked: this tab sends for itself.
    const written = readBeat(store)
    return written === null || written.tab === tab
  }

  async function beat(): Promise<void> {
    if (!running || !options.isVisible() || sending) {
      schedule()
      return
    }
    if (!claim()) {
      schedule()
      return
    }
    sending = true
    const mine = generation
    try {
      await options.send(activeNow())
      if (mine === generation) failures = 0
    } catch {
      if (mine === generation) failures += 1
    } finally {
      sending = false
    }
    if (mine === generation) schedule()
  }

  return {
    start() {
      if (running) return
      running = true
      generation += 1
      failures = 0
      schedule()
    },
    stop() {
      running = false
      generation += 1
      unschedule()
    },
    noteInput() {
      const current = now()
      lastInput = current
      if (store && current - lastShared >= INPUT_SHARE_MS) {
        lastShared = current
        write(store, INPUT_KEY, String(current))
      }
    },
    visibilityChanged() {
      if (!running) return
      unschedule()
      if (options.isVisible()) void beat()
    },
    get running() {
      return running
    }
  }
}
