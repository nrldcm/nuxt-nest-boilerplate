export const TURNSTILE_VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify'
export const TURNSTILE_TIMEOUT_MS = 5000
export const TURNSTILE_MAX_TOKEN_LENGTH = 2048

export type TurnstileFailure = 'missing_token' | 'unreachable' | 'bad_response' | 'rejected' | 'hostname_mismatch' | 'action_mismatch'

export type TurnstileResult = { ok: true } | { ok: false, reason: TurnstileFailure }

export interface TurnstileVerifyOptions {
  secret: string
  token: string | undefined
  remoteIp?: string
  expectedHostname?: string
  expectedAction?: string
  fetch?: typeof fetch
  timeoutMs?: number
}

interface SiteverifyResponse {
  'success'?: unknown
  'hostname'?: unknown
  'action'?: unknown
  'error-codes'?: unknown
}

export async function verifyTurnstile(options: TurnstileVerifyOptions): Promise<TurnstileResult> {
  const { token } = options
  if (!token || token.length > TURNSTILE_MAX_TOKEN_LENGTH) return { ok: false, reason: 'missing_token' }

  const form = new URLSearchParams({ secret: options.secret, response: token })
  if (options.remoteIp) form.set('remoteip', options.remoteIp)

  let data: SiteverifyResponse
  try {
    const response = await (options.fetch ?? globalThis.fetch)(TURNSTILE_VERIFY_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: form,
      redirect: 'error',
      signal: AbortSignal.timeout(options.timeoutMs ?? TURNSTILE_TIMEOUT_MS)
    })
    if (!response.ok) return { ok: false, reason: 'bad_response' }
    data = await response.json() as SiteverifyResponse
  } catch (error) {
    const timedOut = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')
    return { ok: false, reason: timedOut || error instanceof TypeError ? 'unreachable' : 'bad_response' }
  }

  if (typeof data !== 'object' || data === null) return { ok: false, reason: 'bad_response' }
  if (data.success !== true) return { ok: false, reason: 'rejected' }
  if (options.expectedHostname && data.hostname !== options.expectedHostname) return { ok: false, reason: 'hostname_mismatch' }
  if (options.expectedAction && data.action !== options.expectedAction) return { ok: false, reason: 'action_mismatch' }
  return { ok: true }
}
