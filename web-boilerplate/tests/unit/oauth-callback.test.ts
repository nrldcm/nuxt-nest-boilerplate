import { describe, expect, it } from 'vitest'
import { completeOAuthCallback, type OAuthCallbackDeps } from '../../server/utils/oauth-callback'
import { RpcFailure } from '../../server/utils/errors'
import type { SessionData } from '../../server/utils/authed-client'

function setup(options: { flow?: OAuthCallbackDeps['flow']['data'], respond?: () => { status: number, body: unknown } }) {
  const session = { data: { at: 'old' } as SessionData }
  const calls: Array<{ path: string, body: unknown, deviceId?: string }> = []
  let flowCleared = false
  const deps: OAuthCallbackDeps = {
    upstream: {
      async request(call) {
        calls.push({ path: call.path, body: call.body, deviceId: call.deviceId })
        const reply = options.respond?.() ?? { status: 200, body: { accessToken: 'at', refreshToken: 'rt', expiresIn: 900 } }
        return { ...reply, requestId: 'r' }
      }
    },
    session: {
      get data() {
        return session.data
      },
      async update(patch: Partial<SessionData>) {
        session.data = { ...session.data, ...patch }
      },
      async clear() {
        session.data = {}
      }
    },
    flow: {
      data: options.flow ?? { state: 'state-value-1234567890', provider: 'google', intent: 'login', redirect: '/users' },
      clear: async () => {
        flowCleared = true
      }
    },
    deviceId: () => 'dev',
    now: () => 1000
  }
  return { deps, session, calls, cleared: () => flowCleared }
}

const query = { code: 'abc', state: 'state-value-1234567890' }

describe('OAuth callback in the BFF', () => {
  it('stores the session and goes to the saved page', async () => {
    const { deps, session, calls, cleared } = setup({})
    expect(await completeOAuthCallback(deps, 'google', query)).toBe('/users')
    expect(session.data.at).toBe('at')
    expect(calls[0]).toEqual({ path: '/api/v1/auth/oauth/google/callback', body: query, deviceId: 'dev' })
    expect(cleared()).toBe(true)
  })

  it('refuses a state that does not match the sealed flow, without calling the API', async () => {
    const { deps, calls } = setup({})
    expect(await completeOAuthCallback(deps, 'google', { ...query, state: 'state-value-0000000000' })).toBe('/oauth-result?status=expired&provider=google')
    expect(await completeOAuthCallback(setup({ flow: {} }).deps, 'google', query)).toBe('/oauth-result?status=expired&provider=google')
    expect(calls).toHaveLength(0)
  })

  it('refuses a provider that differs from the one started', async () => {
    const { deps } = setup({})
    expect(await completeOAuthCallback(deps, 'facebook', query)).toBe('/oauth-result?status=expired&provider=facebook')
  })

  it('reports a denied consent without calling the API', async () => {
    const { deps, calls } = setup({})
    expect(await completeOAuthCallback(deps, 'google', { state: query.state, error: 'access_denied' })).toBe('/oauth-result?status=denied&provider=google')
    expect(calls).toHaveLength(0)
  })

  it('continues to MFA with the token kept in the session', async () => {
    const { deps, session } = setup({ respond: () => {
      throw new RpcFailure(401, 'mfa', { errorCode: 'mfa_required', upstreamBody: { mfaToken: 'tok', methods: [{ type: 'totp' }] } })
    } })
    expect(await completeOAuthCallback(deps, 'google', query)).toBe('/login?step=mfa&redirect=%2Fusers')
    expect(session.data.mfa).toMatchObject({ token: 'tok', kind: 'login' })
    expect(session.data.at).toBeUndefined()
  })

  it('shows the pending approval screen for 202', async () => {
    const { deps } = setup({ respond: () => ({ status: 202, body: { errorCode: 'pending_approval' } }) })
    expect(await completeOAuthCallback(deps, 'google', query)).toBe('/oauth-result?status=pending_approval&provider=google')
  })

  it('shows the link required screen for 409 and never signs in', async () => {
    const { deps, session } = setup({ respond: () => {
      throw new RpcFailure(409, 'link', { errorCode: 'link_required' })
    } })
    expect(await completeOAuthCallback(deps, 'google', query)).toBe('/oauth-result?status=link_required&provider=google')
    expect(session.data.at).toBe('old')
  })

  it('maps disabled provider, maintenance and failures to clear screens', async () => {
    const off = setup({ respond: () => {
      throw new RpcFailure(503, 'off', { errorCode: 'feature_disabled' })
    } })
    expect(await completeOAuthCallback(off.deps, 'google', query)).toBe('/oauth-result?status=unavailable&provider=google')
    const maintenance = setup({ respond: () => {
      throw new RpcFailure(503, 'm', { errorCode: 'maintenance' })
    } })
    expect(await completeOAuthCallback(maintenance.deps, 'google', query)).toBe('/oauth-result?status=maintenance&provider=google')
    const broken = setup({ respond: () => {
      throw new RpcFailure(500, 'x')
    } })
    expect(await completeOAuthCallback(broken.deps, 'google', query)).toBe('/oauth-result?status=error&provider=google')
  })

  it('returns to the profile after linking', async () => {
    const { deps } = setup({ flow: { state: 'state-value-1234567890', provider: 'google', intent: 'link' }, respond: () => ({ status: 200, body: { linked: true } }) })
    expect(await completeOAuthCallback(deps, 'google', query)).toBe('/profile?tab=social&linked=google')
  })

  it('ignores an open-redirect target', async () => {
    const { deps } = setup({ flow: { state: 'state-value-1234567890', provider: 'google', intent: 'login', redirect: '//evil.example' } })
    expect(await completeOAuthCallback(deps, 'google', query)).toBe('/')
  })
})
