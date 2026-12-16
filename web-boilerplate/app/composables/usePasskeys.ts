import { browserSupportsWebAuthn, browserSupportsWebAuthnAutofill, startAuthentication, startRegistration, WebAuthnAbortService } from '@simplewebauthn/browser'
import type { PublicKeyCredentialCreationOptionsJSON, PublicKeyCredentialRequestOptionsJSON } from '@simplewebauthn/browser'
import type { OpInput } from '#shared/rpc/contract'
import type { LoginResult, MfaVerifyResult, Passkey } from '#shared/types/identity-spec'

/** What the browser can do with passkeys, asked once on the client. */
export function usePasskeySupport() {
  const supported = useState('passkey-supported', () => false)
  const autofill = useState('passkey-autofill', () => false)
  const checked = useState('passkey-checked', () => false)

  async function check(): Promise<void> {
    if (!import.meta.client || checked.value) return
    supported.value = browserSupportsWebAuthn()
    autofill.value = supported.value && await browserSupportsWebAuthnAutofill().catch(() => false)
    checked.value = true
  }

  return { supported, autofill, checked, check }
}

/** The library's answer has the fields the contract checks, but its type has no index signature. */
const answerOf = <K extends 'passkeys.registerVerify' | 'auth.passkeyLogin' | 'auth.mfaPasskeyVerify'>(response: object) => response as OpInput<K>['response']

/**
 * The browser side of the passkey ceremonies. Every call goes through the web server (`useRpc`), which keeps the ticket of a
 * sign-in and forwards the answer to the API; the API checks the answer, the domain and the allowed addresses.
 */
export function usePasskeys() {
  const rpc = useRpc()

  /** Asks the device for a new passkey and saves it. Needs a recent step-up (asked for by the rpc layer). */
  async function register(name?: string): Promise<Passkey> {
    const { options } = await rpc.call('passkeys.registerOptions')
    const response = await startRegistration({ optionsJSON: options as unknown as PublicKeyCredentialCreationOptionsJSON })
    return rpc.call('passkeys.registerVerify', { ...(name ? { name } : {}), response: answerOf<'passkeys.registerVerify'>(response) })
  }

  /**
   * Signs in with a passkey and nothing typed. With `conditional` the browser offers the passkey in the email field
   * (autofill) and the promise stays open until the person picks one.
   */
  async function signIn(conditional = false): Promise<LoginResult> {
    const { options } = await rpc.call('auth.passkeyOptions')
    const response = await startAuthentication({ optionsJSON: options as unknown as PublicKeyCredentialRequestOptionsJSON, useBrowserAutofill: conditional })
    return rpc.call('auth.passkeyLogin', { response: answerOf<'auth.passkeyLogin'>(response) })
  }

  /** Answers the second check of a sign-in or a step-up with a passkey. */
  async function verify(rememberDevice = false): Promise<MfaVerifyResult> {
    const { options } = await rpc.call('auth.mfaPasskeyOptions')
    const response = await startAuthentication({ optionsJSON: options as unknown as PublicKeyCredentialRequestOptionsJSON })
    return rpc.call('auth.mfaPasskeyVerify', { response: answerOf<'auth.mfaPasskeyVerify'>(response), ...(rememberDevice ? { rememberDevice: true } : {}) })
  }

  /** Stops a prompt that is still open (the person left the page). */
  function cancel(): void {
    WebAuthnAbortService.cancelCeremony()
  }

  return { register, signIn, verify, cancel }
}
