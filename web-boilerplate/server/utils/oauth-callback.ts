import { timingSafeEqual } from 'node:crypto'
import type { OAuthProvider } from '../../shared/types/api'
import { safeRedirect } from '../../shared/validation/redirect'
import { storeTokens, type SessionStore } from './authed-client'
import { RpcFailure } from './errors'
import { pendingFromFailure } from './mfa-session'
import type { OAuthFlowData } from './oauth-flow'
import type { TokenPair } from './token-refresher'
import type { Upstream } from './upstream'

export interface OAuthCallbackDeps {
  upstream: Upstream
  session: SessionStore
  flow: { data: OAuthFlowData, clear: () => Promise<unknown> }
  deviceId: () => string
  clientIp?: string
  userAgent?: string
  edge?: Record<string, string>
  now: () => number
}

export interface OAuthCallbackQuery {
  code?: string
  state?: string
  error?: string
}

export type OAuthResultStatus = 'link_required' | 'pending_approval' | 'denied' | 'expired' | 'unavailable' | 'maintenance' | 'error'

const sameSecret = (a: string, b: string): boolean => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b))

export function resultPath(status: OAuthResultStatus, provider: OAuthProvider): string {
  return `/oauth-result?status=${status}&provider=${provider}`
}

function failureStatus(error: unknown): OAuthResultStatus {
  if (!(error instanceof RpcFailure)) return 'error'
  if (error.errorCode === 'link_required') return 'link_required'
  if (error.errorCode === 'pending_approval') return 'pending_approval'
  if (error.errorCode === 'feature_disabled') return 'unavailable'
  if (error.errorCode === 'maintenance') return 'maintenance'
  if (error.status === 400 || error.status === 401) return 'expired'
  return 'error'
}

export async function completeOAuthCallback(deps: OAuthCallbackDeps, provider: OAuthProvider, query: OAuthCallbackQuery): Promise<string> {
  const flow = { ...deps.flow.data }
  await deps.flow.clear()
  const redirect = safeRedirect(flow.redirect)

  if (!flow.state || flow.provider !== provider || !query.state || !sameSecret(flow.state, query.state)) return resultPath('expired', provider)
  if (query.error || !query.code) return resultPath('denied', provider)

  try {
    const { status, body } = await deps.upstream.request({
      method: 'POST',
      path: `/api/v1/auth/oauth/${provider}/callback`,
      body: { code: query.code, state: query.state },
      clientIp: deps.clientIp,
      userAgent: deps.userAgent,
      edge: deps.edge,
      deviceId: deps.deviceId()
    }, { trusted: true })
    const payload = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>
    if (status === 202 || payload.errorCode === 'pending_approval') return resultPath('pending_approval', provider)
    if (payload.linked === true || flow.intent === 'link') return `/profile?tab=social&linked=${provider}`
    if (typeof payload.accessToken !== 'string' || typeof payload.refreshToken !== 'string') return resultPath('error', provider)
    await deps.session.clear()
    await storeTokens(deps.session, payload as unknown as TokenPair, deps.now())
    return redirect
  } catch (error) {
    const pending = pendingFromFailure(error, deps.now())
    if (pending) {
      await deps.session.clear()
      await deps.session.update({ mfa: pending })
      return redirect === '/' ? '/login?step=mfa' : `/login?step=mfa&redirect=${encodeURIComponent(redirect)}`
    }
    return resultPath(failureStatus(error), provider)
  }
}
