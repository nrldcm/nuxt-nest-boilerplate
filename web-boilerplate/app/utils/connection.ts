import { describeError } from './rpc-error'

const UNREACHABLE_CODES = new Set(['network', 'upstream_unreachable', 'upstream_error'])

/**
 * Whether a failure means the system could not be reached at all (network, web server or API down), as opposed to
 * an answer the system gave on purpose, such as "not allowed", "maintenance" or "feature turned off".
 */
export function isConnectionError(error: unknown): boolean {
  const info = describeError(error)
  if (info.errorCode && UNREACHABLE_CODES.has(info.errorCode)) return true
  return info.status === 0 || ((info.status === 502 || info.status === 504) && !info.errorCode)
}

/** Seconds before the next automatic try: 3, 5, 10, 20, then every 30. */
export function reconnectDelaySeconds(attempt: number): number {
  return [3, 5, 10, 20][attempt] ?? 30
}
