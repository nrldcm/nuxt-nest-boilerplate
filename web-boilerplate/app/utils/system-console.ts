import type { ConsoleStatus } from '#shared/types/system-console'
import { describeError } from './rpc-error'

export type ConsoleAvailability
  /** Waiting for the API's answer. */
  = | 'checking'
  /** The console is on and this account may use it. */
    | 'enabled'
  /** The API does not have the console: SYSTEM_CONSOLE_ENABLED is not true. */
    | 'disabled'
  /** The console is on but limited to other network addresses. */
    | 'blocked'
  /** This account does not hold the console permissions. */
    | 'denied'
  /** The API could not be asked (network or server fault). */
    | 'unavailable'

export const CONSOLE_PERMISSIONS = ['system:config:read', 'system:restart'] as const

/** The routes of a console that is turned off are not registered, so the API answers "not found". */
export function consoleAvailability(options: { permitted: boolean, status: ConsoleStatus | null, error: unknown, loading: boolean }): ConsoleAvailability {
  if (!options.permitted) return 'denied'
  if (options.status) return 'enabled'
  if (options.error) {
    const info = describeError(options.error)
    if (info.status === 404) return 'disabled'
    if (info.status === 403) return info.errorCode === 'console_ip_not_allowed' ? 'blocked' : 'denied'
    return 'unavailable'
  }
  return options.loading ? 'checking' : 'denied'
}

export const DISABLED_TITLE = 'The system console is turned off'
export const DISABLED_STEPS = [
  'Set SYSTEM_CONSOLE_ENABLED=true in the API server\'s real environment (its env file or process settings). It cannot be changed from here.',
  'Make sure CONFIG_MASTER_KEY is set: it encrypts the secrets the console stores.',
  'Restart the API server.'
] as const

/** Where the sidebar link goes: accounts that can only restart servers start there. */
export function consoleHome(canReadConfig: boolean): string {
  return canReadConfig ? '/system' : '/system/servers'
}
