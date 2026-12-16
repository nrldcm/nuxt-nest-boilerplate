import { describeError } from './rpc-error'

export type MfaFailureKind = 'invalid' | 'expired' | 'cooldown' | 'unavailable' | 'locked' | 'session' | 'other'

export interface MfaFailure {
  kind: MfaFailureKind
  message: string
  retryAfter?: number
}

function wait(seconds: number | undefined): string {
  if (!seconds) return 'a little while'
  return seconds >= 120 ? `${Math.ceil(seconds / 60)} minutes` : `${seconds} seconds`
}

export function classifyMfaError(error: unknown): MfaFailure {
  const info = describeError(error)
  const retryAfter = typeof info.details?.retryAfter === 'number' ? info.details.retryAfter : undefined
  switch (info.errorCode) {
    case 'mfa_invalid':
      return { kind: 'invalid', message: 'That code is not correct. Check it and try again.' }
    case 'otp_expired':
      return { kind: 'expired', message: 'That code has expired. Send yourself a new one.' }
    case 'otp_cooldown':
      return { kind: 'cooldown', message: `Please wait ${wait(retryAfter)} before asking for another code.`, retryAfter }
    case 'mfa_method_unavailable':
    case 'feature_disabled':
      return { kind: 'unavailable', message: 'This method is not available right now. Try another one.' }
    case 'passkey_invalid':
    case 'passkey_unknown':
    case 'passkey_not_verified':
    case 'passkey_cloned':
    case 'passkey_expired':
      return { kind: 'other', message: info.message }
    case 'mfa_session_expired':
      return { kind: 'session', message: 'This verification timed out. Start again.' }
    default:
  }
  if (info.status === 423 || (info.status === 429)) {
    return { kind: 'locked', message: `Too many attempts. Try again in ${wait(retryAfter)}.`, retryAfter }
  }
  if (info.status === 401) return { kind: 'session', message: 'This verification timed out. Start again.' }
  return { kind: 'other', message: info.message }
}
