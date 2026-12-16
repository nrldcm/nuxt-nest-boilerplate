import type { MfaContext, MfaMethodOption, StepUpContext } from '../../shared/types/identity-spec'
import { RpcFailure, sessionExpired, unauthenticated } from './errors'
import type { TokenPair, TokenRefresher } from './token-refresher'
import type { Upstream, UpstreamCall } from './upstream'

export interface PendingMfa {
  token: string
  kind: 'login' | 'step_up'
  context: MfaContext
  methods: MfaMethodOption[]
  /** Step-up only: what the check is for (a key from shared/types/step-up-actions.ts), sent again when the other device is asked. */
  action?: string
  /** Days this device can be trusted for after a sign-in code; 0 when the organization does not allow it. */
  trustDays?: number
  exp: number
}

export interface StepUpGrant {
  token: string
  exp: number
}

export interface SessionData {
  at?: string
  rt?: string
  exp?: number
  mfa?: PendingMfa
  /** Sign in with a passkey: the ticket the API gave with the options. It stays here and is never sent to the browser. */
  pk?: { ticket: string, exp: number }
  su?: Partial<Record<StepUpContext, StepUpGrant>>
}

export interface SessionStore {
  readonly data: SessionData
  update: (data: Partial<SessionData>) => Promise<unknown>
  clear: () => Promise<unknown>
}

export type AuthedCall = Omit<UpstreamCall, 'bearer' | 'clientIp' | 'userAgent' | 'edge' | 'requestId' | 'stepUp' | 'deviceId'> & { stepUp?: StepUpContext }

type ClientCall = Pick<UpstreamCall, 'clientIp' | 'userAgent' | 'edge' | 'deviceId'>

export interface AuthedClientDeps {
  upstream: Upstream
  refresher: TokenRefresher
  now?: () => number
  earlyRefreshMs?: number
}

export async function storeTokens(session: SessionStore, pair: TokenPair, now: number): Promise<void> {
  await session.update({
    at: pair.accessToken,
    rt: pair.refreshToken,
    exp: now + pair.expiresIn * 1000
  })
}

/**
 * Whether a 401 is about the access token. The API sends those without an error code (or with `session_terminated`).
 * A 401 with a code of its own answers the request, such as a wrong verification code: sending it again would use up a
 * second try, and the person is still signed in.
 */
function isTokenRefused(error: unknown): boolean {
  return error instanceof RpcFailure && error.status === 401 && (!error.errorCode || error.errorCode === 'session_terminated')
}

export function createAuthedClient(deps: AuthedClientDeps) {
  const now = deps.now ?? Date.now
  const earlyMs = deps.earlyRefreshMs ?? 10_000

  async function refreshSession(session: SessionStore): Promise<string> {
    const refreshToken = session.data.rt
    if (!refreshToken) throw unauthenticated()
    let pair: TokenPair
    try {
      pair = await deps.refresher.refresh(refreshToken)
    } catch (error) {
      if (error instanceof RpcFailure && error.status >= 400 && error.status < 500) {
        await session.clear()
        throw sessionExpired()
      }
      throw error
    }
    await storeTokens(session, pair, now())
    return pair.accessToken
  }

  function stepUpToken(session: SessionStore, context: StepUpContext | undefined): string | undefined {
    if (!context) return undefined
    const grant = session.data.su?.[context]
    return grant && grant.exp > now() ? grant.token : undefined
  }

  async function forgetStepUp(session: SessionStore, context: StepUpContext | undefined): Promise<void> {
    if (!context || !session.data.su?.[context]) return
    const { [context]: _dropped, ...rest } = session.data.su
    await session.update({ su: rest })
  }

  async function send<T>(session: SessionStore, call: AuthedCall, token: string, client: ClientCall): Promise<T> {
    const { stepUp, ...upstreamCall } = call
    try {
      return (await deps.upstream.request({ ...upstreamCall, bearer: token, stepUp: stepUpToken(session, stepUp), ...client })).body as T
    } catch (error) {
      if (error instanceof RpcFailure && error.errorCode === 'step_up_required') await forgetStepUp(session, stepUp)
      throw error
    }
  }

  async function request<T>(session: SessionStore, call: AuthedCall, client: ClientCall = {}): Promise<T> {
    if (!session.data.rt) throw unauthenticated()
    const expiring = !session.data.at || (session.data.exp ?? 0) - now() < earlyMs
    let token = expiring ? await refreshSession(session) : session.data.at!

    try {
      return await send<T>(session, call, token, client)
    } catch (error) {
      if (!isTokenRefused(error)) throw error
      const current = session.data.at
      token = current && current !== token ? current : await refreshSession(session)
      try {
        return await send<T>(session, call, token, client)
      } catch (retryError) {
        if (isTokenRefused(retryError)) {
          await session.clear()
          throw sessionExpired()
        }
        throw retryError
      }
    }
  }

  return { request, refreshSession }
}
