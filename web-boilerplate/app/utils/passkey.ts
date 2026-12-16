import { WebAuthnError } from '@simplewebauthn/browser'
import { RpcError, describeError } from './rpc-error'

export type PasskeyStep = 'add' | 'sign-in' | 'verify'

export interface PasskeyProblem {
  /** `aborted` is not shown at all: another prompt took the place of this one. */
  kind: 'unsupported' | 'cancelled' | 'aborted' | 'insecure' | 'already' | 'unusable' | 'unknown' | 'other'
  message: string
}

export const PASSKEYS_UNSUPPORTED = 'This browser or device cannot use passkeys. Try another browser, or use another way to sign in.'

const CANCELLED: Record<PasskeyStep, string> = {
  'add': 'The passkey was not added. You cancelled, or the request ran out of time. Try again when you are ready.',
  'sign-in': 'The passkey sign-in was cancelled, or the request ran out of time. Try again, or use another way to sign in.',
  'verify': 'The passkey check was cancelled, or the request ran out of time. Try again, or use another way below.'
}

const FAILED: Record<PasskeyStep, string> = {
  'add': 'The passkey could not be added. Try again.',
  'sign-in': 'The passkey could not be used. Try again, or use another way to sign in.',
  'verify': 'The passkey could not be used. Try again, or use another way below.'
}

/** What the browser raised, whether it came wrapped by @simplewebauthn/browser or not. */
function browserName(error: unknown): string {
  if (!(error instanceof Error)) return ''
  if (error instanceof WebAuthnError && error.cause instanceof Error) return error.cause.name
  return error.name
}

/**
 * Plain words for what went wrong with a passkey prompt. Errors that came from the server (an unknown passkey, a refused
 * answer) carry their own plain message and are passed through by the caller; this handles what the browser raises.
 */
export function passkeyProblem(error: unknown, step: PasskeyStep): PasskeyProblem {
  if (error instanceof WebAuthnError) {
    switch (error.code) {
      case 'ERROR_CEREMONY_ABORTED':
        return { kind: 'aborted', message: '' }
      case 'ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED':
        return { kind: 'already', message: 'This device already has a passkey for your account. Use another device or a security key to add one more.' }
      case 'ERROR_INVALID_DOMAIN':
      case 'ERROR_INVALID_RP_ID':
        return { kind: 'insecure', message: 'Passkeys do not work on this web address. Open the app from its normal address, and use a secure (https) connection.' }
      case 'ERROR_AUTHENTICATOR_MISSING_USER_VERIFICATION_SUPPORT':
        return { kind: 'unusable', message: 'This device cannot check that it is you (fingerprint, face or PIN), which is needed here. Try another device.' }
      case 'ERROR_AUTHENTICATOR_MISSING_DISCOVERABLE_CREDENTIAL_SUPPORT':
      case 'ERROR_AUTHENTICATOR_NO_SUPPORTED_PUBKEYCREDPARAMS_ALG':
        return { kind: 'unusable', message: 'This device or security key cannot make a passkey for this site. Try another one.' }
      default:
    }
  }
  switch (browserName(error)) {
    case 'NotAllowedError':
    case 'AbortError':
      return { kind: 'cancelled', message: CANCELLED[step] }
    case 'InvalidStateError':
      return { kind: 'already', message: 'This device already has a passkey for your account. Use another device or a security key to add one more.' }
    case 'SecurityError':
      return { kind: 'insecure', message: 'Passkeys do not work on this web address. Open the app from its normal address, and use a secure (https) connection.' }
    case 'NotSupportedError':
      return { kind: 'unusable', message: 'This device or security key cannot make a passkey for this site. Try another one.' }
    default:
      return { kind: 'other', message: FAILED[step] }
  }
}

/** The words for a passkey the server does not know, on a sign-in with no email typed. */
export const PASSKEY_UNKNOWN = 'This passkey is not saved for any account here. Use another way to sign in, then add it in your profile.'

/** True when the person did something (cancelled, closed the prompt, a newer prompt replaced this one) rather than something failing. */
export function isPasskeyAbort(error: unknown): boolean {
  return passkeyProblem(error, 'sign-in').kind === 'aborted'
}

/**
 * The sentence to show for a failed passkey step, or null when nothing should be shown (another prompt replaced this one, or
 * a background autofill prompt was simply ignored).
 */
export function passkeyFailureMessage(error: unknown, step: PasskeyStep, options: { quiet?: boolean } = {}): string | null {
  if (error instanceof RpcError) {
    if (error.errorCode === 'passkey_unknown' && step === 'sign-in') return PASSKEY_UNKNOWN
    return describeError(error).message
  }
  const problem = passkeyProblem(error, step)
  if (problem.kind === 'aborted') return null
  if (options.quiet && problem.kind === 'cancelled') return null
  return problem.message
}
