import type { ConfigTarget, RestartMode, RestartResult, ServiceInstance } from '#shared/types/system-console'

/**
 * Follows a restart from the list of instances the API reports.
 *
 * A restarted server is a new process that registers as a new instance, so progress is counted:
 * the servers that were asked to restart must stop, and as many new ones must come online.
 * The functions are pure; the page feeds them one reading after another (a reading is `null` when the API
 * could not be reached, which is normal while the only API server restarts).
 */

/** No change for this long counts as stalled (the API gives up on a rolling restart by itself too). */
export const RESTART_STALL_MS = 120_000
/** Clock difference tolerated between servers when deciding whether an instance started after the request. */
const CLOCK_SKEW_MS = 5000

export type TargetPhase = 'waiting' | 'draining' | 'restarting' | 'stopped' | 'cancelled'
export type StalledReason = 'cancelled' | 'no_progress' | 'unreachable'

export interface RestartTracker {
  service: ConfigTarget
  mode: RestartMode
  requestId: string
  /** Server time of the request, in milliseconds. */
  requestedAt: number
  startedAt: number
  /** Instances that existed before the restart. */
  knownIds: string[]
  targetIds: string[]
  names: Record<string, string>
  expected: number
  phases: Record<string, TargetPhase>
  back: number
  signature: string
  lastChangeAt: number
  unreachableSince: number | null
}

export interface RestartTargetView {
  id: string
  name: string
  phase: TargetPhase
}

export interface RestartView {
  outcome: 'running' | 'finished' | 'stalled'
  stalledReason: StalledReason | null
  /** The API could not be reached on the last reading. */
  waitingForApi: boolean
  targets: RestartTargetView[]
  back: number
  expected: number
  elapsedMs: number
}

export function startRestart(result: RestartResult, before: readonly ServiceInstance[], now: number, instanceId?: string): RestartTracker {
  const rows = before.filter(row => row.service === result.service)
  const targets = result.mode === 'single'
    ? rows.filter(row => row.id === instanceId)
    : rows.filter(row => row.status === 'online')
  const phases: Record<string, TargetPhase> = Object.fromEntries(targets.map(row => [row.id, 'waiting' as TargetPhase]))
  const tracker: RestartTracker = {
    service: result.service,
    mode: result.mode,
    requestId: result.requestId,
    requestedAt: Date.parse(result.requestedAt),
    startedAt: now,
    knownIds: rows.map(row => row.id),
    targetIds: targets.map(row => row.id),
    names: Object.fromEntries(targets.map(row => [row.id, row.hostname])),
    expected: Math.max(result.instances, 1),
    phases,
    back: 0,
    signature: '',
    lastChangeAt: now,
    unreachableSince: null
  }
  return { ...tracker, signature: signatureOf(tracker) }
}

function signatureOf(tracker: Pick<RestartTracker, 'targetIds' | 'phases' | 'back'>): string {
  return `${tracker.targetIds.map(id => tracker.phases[id]).join(',')}|${tracker.back}`
}

function phaseOf(row: ServiceInstance | undefined): TargetPhase {
  if (!row) return 'stopped'
  switch (row.status) {
    case 'draining': return 'draining'
    case 'restarting': return 'restarting'
    case 'offline': return 'stopped'
    default: return row.restartRequestedAt ? 'waiting' : 'cancelled'
  }
}

function viewOf(tracker: RestartTracker, outcome: RestartView['outcome'], stalledReason: StalledReason | null, waitingForApi: boolean, now: number): RestartView {
  return {
    outcome,
    stalledReason,
    waitingForApi,
    targets: tracker.targetIds.map(id => ({ id, name: tracker.names[id] ?? id, phase: tracker.phases[id] ?? 'waiting' })),
    back: tracker.back,
    expected: tracker.expected,
    elapsedMs: Math.max(0, now - tracker.startedAt)
  }
}

/** What to show right after the request, before the first reading. */
export function currentView(tracker: RestartTracker, now: number): RestartView {
  return viewOf(tracker, 'running', null, false, now)
}

/** Takes the next reading (`null` when the API did not answer) and returns the updated tracker and what to show. */
export function observeRestart(previous: RestartTracker, reading: readonly ServiceInstance[] | null, now: number, stallMs: number = RESTART_STALL_MS): { tracker: RestartTracker, view: RestartView } {
  if (reading === null) {
    const unreachableSince = previous.unreachableSince ?? now
    const tracker = { ...previous, unreachableSince }
    const stalled = now - unreachableSince > stallMs
    return { tracker, view: viewOf(tracker, stalled ? 'stalled' : 'running', stalled ? 'unreachable' : null, true, now) }
  }

  const rows = reading.filter(row => row.service === previous.service)
  const byId = new Map(rows.map(row => [row.id, row]))
  const known = new Set(previous.knownIds)
  const phases = Object.fromEntries(previous.targetIds.map(id => [id, phaseOf(byId.get(id))])) as Record<string, TargetPhase>
  const fresh = rows.filter(row => !known.has(row.id) && row.status === 'online' && Date.parse(row.startedAt) >= previous.requestedAt - CLOCK_SKEW_MS)
  const back = Math.min(fresh.length, previous.expected)

  const next: RestartTracker = { ...previous, phases, back, unreachableSince: null }
  const signature = signatureOf(next)
  // Coming back from an unreachable API counts as progress, so the clock starts again.
  const progressed = signature !== previous.signature || previous.unreachableSince !== null
  const tracker: RestartTracker = { ...next, signature, lastChangeAt: progressed ? now : previous.lastChangeAt }

  const all = previous.targetIds.map(id => phases[id])
  if (all.includes('cancelled')) return { tracker, view: viewOf(tracker, 'stalled', 'cancelled', false, now) }
  if (all.every(phase => phase === 'stopped') && back >= previous.expected) return { tracker, view: viewOf(tracker, 'finished', null, false, now) }
  if (now - tracker.lastChangeAt > stallMs) return { tracker, view: viewOf(tracker, 'stalled', 'no_progress', false, now) }
  return { tracker, view: viewOf(tracker, 'running', null, false, now) }
}

export const PHASE_LABELS: Record<TargetPhase, string> = {
  waiting: 'Waiting its turn',
  draining: 'Finishing requests',
  restarting: 'Restarting',
  stopped: 'Stopped, starting again',
  cancelled: 'Not restarted'
}

/** The headline and one sentence for the progress card. */
export function restartMessage(view: RestartView): { title: string, text: string, color: 'info' | 'success' | 'warning' | 'error' } {
  const done = `${view.back} of ${view.expected} back online`
  if (view.outcome === 'finished') {
    return { title: 'Restart finished', text: view.expected === 1 ? 'The server is back online.' : `All ${view.expected} servers are back online.`, color: 'success' }
  }
  if (view.outcome === 'stalled') {
    if (view.stalledReason === 'cancelled') {
      return { title: 'Restart stopped', text: `The API stopped the restart because a server did not come back in time (${done}). Check that the process manager starts it again, then restart the rest.`, color: 'error' }
    }
    if (view.stalledReason === 'unreachable') {
      return { title: 'Restart stalled', text: 'The API has not answered for a long time. The server may not have started again: check the process manager and its logs.', color: 'error' }
    }
    return { title: 'Restart stalled', text: `Nothing has changed for a while (${done}). A server may not have started again: check the process manager and its logs.`, color: 'error' }
  }
  if (view.waitingForApi) {
    return { title: 'Waiting for the server to come back', text: 'The API is not answering, which is normal while it restarts. This page keeps trying.', color: 'info' }
  }
  return { title: 'Restarting', text: `${done}.`, color: 'info' }
}

export function isSettled(view: RestartView): boolean {
  return view.outcome !== 'running'
}

/** How long to wait before the next reading: quick while a restart is on, slower after repeated failures. */
export function restartPollDelay(failures: number): number {
  return Math.min(2000 * 2 ** Math.min(failures, 2), 8000)
}
