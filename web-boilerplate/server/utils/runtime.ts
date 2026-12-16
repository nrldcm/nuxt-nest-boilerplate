import { KeyRing } from '../../shared/crypto/jwe'
import { RateLimiter, ReplayGuard } from './request-guard'
import { TokenRefresher, type TokenPair } from './token-refresher'
import { createUpstream, type Upstream } from './upstream'
import { getEnv } from './env'
import { createRequestSigner } from './signing'

export interface Runtime {
  upstream: Upstream
  responseKeys: KeyRing
  rpcKeys: KeyRing
  refresher: TokenRefresher
  rateLimiter: RateLimiter
  loginLimiter: RateLimiter
  replay: ReplayGuard
  turnstileFetch?: typeof fetch
}

let runtime: Runtime | undefined

export function getRuntime(): Runtime {
  if (runtime) return runtime
  const env = getEnv()
  const responseKeys = new KeyRing(env.responseKeyRotationSeconds, 60)
  const upstream = createUpstream({
    baseUrl: env.apiBaseUrl,
    mode: env.apiResponseEncryption,
    keys: responseKeys,
    timeoutMs: env.upstreamTimeoutMs,
    signer: env.signing ? createRequestSigner(env.signing) : undefined
  })
  const refresher = new TokenRefresher(async (refreshToken) => {
    const result = await upstream.request(
      { method: 'POST', path: '/api/v1/auth/refresh', body: { refreshToken } },
      { trusted: true }
    )
    return result.body as TokenPair
  }, { graceMs: env.refreshGraceSeconds * 1000 })
  runtime = {
    upstream,
    responseKeys,
    rpcKeys: new KeyRing(env.rpcKeyRotationSeconds, 600),
    refresher,
    rateLimiter: new RateLimiter(env.rateLimitPerMinute),
    loginLimiter: new RateLimiter(env.loginRateLimitPerMinute),
    replay: new ReplayGuard()
  }
  return runtime
}
