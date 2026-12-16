import { completeOAuthCallback } from '../../../../utils/oauth-callback'
import { ensureDeviceId } from '../../../../utils/device'
import { getOAuthFlow } from '../../../../utils/oauth-flow'
import { getRuntime } from '../../../../utils/runtime'
import { clientInfoOf, getAppSession, requestIpOf } from '../../../../utils/session'
import type { OAuthProvider } from '../../../../../shared/types/api'

const PROVIDERS: readonly string[] = ['google', 'facebook']

function single(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 && value.length <= 2048 ? value : undefined
}

function escapeAttribute(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

export default defineEventHandler(async (event) => {
  const provider = getRouterParam(event, 'provider')
  if (!provider || !PROVIDERS.includes(provider)) throw createError({ statusCode: 404, statusMessage: 'Not found' })

  const runtime = getRuntime()
  const limit = runtime.loginLimiter.consume(`oauth:${requestIpOf(event) ?? 'unknown'}`)
  setResponseHeader(event, 'cache-control', 'no-store')
  setResponseHeader(event, 'content-type', 'text/html; charset=utf-8')

  const query = getQuery(event)
  const target = limit.allowed
    ? await completeOAuthCallback({
        upstream: runtime.upstream,
        session: await getAppSession(event),
        flow: await getOAuthFlow(event),
        deviceId: () => ensureDeviceId(event),
        ...clientInfoOf(event),
        now: Date.now
      }, provider as OAuthProvider, { code: single(query.code), state: single(query.state), error: single(query.error) })
    : `/oauth-result?status=error&provider=${provider}`

  const href = escapeAttribute(target)
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex"><meta http-equiv="refresh" content="0;url=${href}"><title>Signing in</title></head><body><p>Continuing. <a href="${href}">Continue</a></p></body></html>`
})
