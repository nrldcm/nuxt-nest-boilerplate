import type { AppEnv } from './env'
import { RpcFailure } from './errors'
import type { Runtime } from './runtime'
import { verifyTurnstile } from './turnstile'

export function createHumanCheck(env: Pick<AppEnv, 'turnstile'>, runtime: Pick<Runtime, 'turnstileFetch'>, clientIp: string | undefined) {
  return async (token: string | undefined, action: string): Promise<void> => {
    if (!env.turnstile) return
    const verdict = await verifyTurnstile({
      secret: env.turnstile.secretKey,
      token,
      remoteIp: clientIp,
      expectedHostname: env.turnstile.expectedHostname,
      expectedAction: env.turnstile.expectedAction ? action : undefined,
      fetch: runtime.turnstileFetch
    })
    if (!verdict.ok) throw new RpcFailure(403, 'Verification failed. Reload the page and try again.', { errorCode: 'turnstile_failed' })
  }
}
