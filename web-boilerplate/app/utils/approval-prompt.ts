import type { PendingApproval } from '#shared/types/identity-spec'
import { GENERIC_STEP_UP_LABEL } from '#shared/types/step-up-actions'

/** How often a visible tab asks whether a sign-in is waiting. The API answers from a 2-second cache. */
export const APPROVAL_POLL_MS = 3000

/** Seconds a request has left, by the server's clock (`serverTime`) so a wrong clock on this device does not matter. */
export function secondsLeft(item: Pick<PendingApproval, 'expiresAt'>, serverOffsetMs: number, nowMs: number): number {
  return Math.max(0, Math.ceil((new Date(item.expiresAt).getTime() - (nowMs + serverOffsetMs)) / 1000))
}

/** The difference between the server's clock and this device's, from the `serverTime` of an answer. */
export function serverOffset(serverTime: string, nowMs: number): number {
  const server = new Date(serverTime).getTime()
  return Number.isFinite(server) ? server - nowMs : 0
}

/** The requests that have not run out, newest first. */
export function liveApprovals(items: readonly PendingApproval[], serverOffsetMs: number, nowMs: number): PendingApproval[] {
  return items.filter(item => secondsLeft(item, serverOffsetMs, nowMs) > 0)
}

/** The request to show: the one the person chose while it is still live, otherwise the newest. */
export function currentApproval(items: readonly PendingApproval[], serverOffsetMs: number, nowMs: number, chosenId: string | null = null): PendingApproval | null {
  const live = liveApprovals(items, serverOffsetMs, nowMs)
  return live.find(item => item.id === chosenId) ?? live[0] ?? null
}

export function formatCode(code: string): string {
  return code.length === 6 ? `${code.slice(0, 3)} ${code.slice(3)}` : code
}

type PromptItem = Pick<PendingApproval, 'kind' | 'actionLabel' | 'summary' | 'app'> & { device: Pick<PendingApproval['device'], 'label'> }

/** What the other device wants to do, in plain words. Empty for a sign-in. */
export function approvalWhat(item: Pick<PendingApproval, 'kind' | 'actionLabel' | 'summary' | 'app'>): string {
  if (item.kind !== 'step_up') return ''
  // An app's sentence is only shown together with the app's registered name (see approvalDescription).
  return (item.app && item.summary?.trim()) || item.actionLabel?.trim() || GENERIC_STEP_UP_LABEL
}

export function approvalTitle(item: Pick<PendingApproval, 'kind'> | null | undefined): string {
  return item?.kind === 'step_up' ? 'Is this you?' : 'Is this you signing in?'
}

export function approvalDescription(item: PromptItem | null | undefined): string {
  if (item?.kind === 'step_up' && item.app && item.summary?.trim()) return `${item.app.name} asks you to confirm: ${item.summary.trim()}. Only approve it if you started it.`
  if (item?.kind === 'step_up') return `Someone on ${item.device.label} wants to: ${approvalWhat(item)}. Only approve it if you started it.`
  return 'A sign-in is waiting for your answer. Only approve it if you started it.'
}

/** For screen readers, when a request appears. */
export function approvalAnnouncement(item: PromptItem): string {
  return item.kind === 'step_up'
    ? `A request from ${item.device.label} is waiting for your answer: ${approvalWhat(item)}.`
    : `A sign-in from ${item.device.label} is waiting for your answer.`
}

/** What the Block device button does. A request from a device that is already signed in also ends its sessions. */
export function approvalBlockNote(item: Pick<PendingApproval, 'kind'>): string {
  return item.kind === 'step_up'
    ? 'Not you? Choose Block device. That device is signed out right away and can no longer sign in, even with your password, until you unblock it in your profile. Then change your password.'
    : 'Not you? Choose Block device. That device can no longer sign in, even with your password, until you unblock it in your profile. Then change your password.'
}
