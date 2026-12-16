import type { ConfigTarget, InstanceStatus, RestartAvailability, RestartMode, ServiceInstance } from '#shared/types/system-console'

export const SERVICE_LABELS: Record<ConfigTarget, string> = { api: 'API', web: 'Web' }
export const SERVICE_TITLES: Record<ConfigTarget, string> = { api: 'API servers', web: 'Web servers' }

export const INSTANCE_STATUS_LABELS: Record<InstanceStatus, string> = {
  online: 'Online',
  draining: 'Finishing requests',
  restarting: 'Restarting',
  offline: 'Offline'
}

export const INSTANCE_STATUS_COLORS: Record<InstanceStatus, 'success' | 'warning' | 'neutral'> = {
  online: 'success',
  draining: 'warning',
  restarting: 'warning',
  offline: 'neutral'
}

/** How often the list refreshes while nothing is restarting. */
export const INSTANCES_POLL_MS = 10_000

export function formatUptime(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds))
  const days = Math.floor(total / 86_400)
  const hours = Math.floor((total % 86_400) / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  if (days > 0) return `${days} d ${hours} h`
  if (hours > 0) return `${hours} h ${minutes} min`
  if (minutes > 0) return `${minutes} min`
  return `${total} s`
}

export function formatMemory(megabytes: number | null): string {
  return megabytes === null ? '-' : `${megabytes} MB`
}

export const UNSUPERVISED_SENTENCE = 'Restart is off because nothing is set up to start the server again after it stops: run it under Docker, systemd, PM2 or Kubernetes, then set RESTART_SUPERVISED=true.'

/** One sentence for why the restart buttons are off, or null when they work. */
export function restartOffReason(restart: RestartAvailability | undefined, canRestart: boolean): string | null {
  if (!canRestart) return 'Your account can see the servers but not restart them.'
  if (!restart) return null
  return restart.available ? null : UNSUPERVISED_SENTENCE
}

export interface InstanceView extends ServiceInstance {
  /** The saved configuration is newer than the one this instance started with, and at least one change needs a restart. */
  needsRestart: boolean
  /** The version this instance runs is older than the newest applied one. */
  behind: boolean
}

/**
 * Marks which instances still run an older configuration.
 * `latest` is the newest applied version of the service; `restartKeys` are the settings whose saved change waits for a restart.
 * Without the list (the account cannot read settings) an older version alone counts.
 */
export function viewInstances(items: readonly ServiceInstance[], latest: number | undefined, restartKeys: readonly string[] | null): InstanceView[] {
  return items.map((item) => {
    const behind = latest !== undefined && item.status === 'online' && item.configVersion < latest
    return { ...item, behind, needsRestart: behind && (restartKeys === null || restartKeys.length > 0) }
  })
}

export function liveInstances(items: readonly ServiceInstance[], service: ConfigTarget): ServiceInstance[] {
  return items.filter(item => item.service === service && item.status === 'online')
}

export const RESTART_MODE_LABELS: Record<RestartMode, string> = {
  single: 'Restart this server',
  rolling: 'Restart all, one by one',
  all: 'Restart all at once'
}

/** What people will notice, in short sentences, for the confirm step. */
export function restartImpact(options: { service: ConfigTarget, mode: RestartMode, live: number, targetIsCurrent: boolean }): { level: 'info' | 'warning', lines: string[] } {
  const { service, mode, live, targetIsCurrent } = options
  const who = service === 'web' ? 'the website' : 'the API'
  const lines: string[] = []
  let level: 'info' | 'warning' = 'info'

  if (mode === 'rolling') {
    lines.push(live > 1
      ? `Each server stops taking new requests, finishes current ones (up to 30 seconds) and starts again. The next one waits until it is back. The others keep serving, so most people notice nothing.`
      : `There is only one server, so ${who} is unavailable while it starts again, usually under a minute.`)
  } else if (mode === 'all' || live <= 1) {
    level = 'warning'
    lines.push(mode === 'all' && live > 1
      ? `All ${live} servers stop together, so ${who} is unavailable until they start again, usually under a minute.`
      : `This is the only running server, so ${who} is unavailable while it starts again, usually under a minute.`)
  } else {
    lines.push(`This server stops taking new requests, finishes current ones (up to 30 seconds) and starts again. The other ${live - 1} keep serving, so most people notice nothing.`)
  }
  lines.push('Requests still running after 30 seconds are cut off.')
  if (targetIsCurrent || (service === 'api' && mode !== 'single')) {
    lines.push('This page may lose its connection for a moment. It reconnects by itself and shows when the restart is done.')
  }
  return { level, lines }
}
