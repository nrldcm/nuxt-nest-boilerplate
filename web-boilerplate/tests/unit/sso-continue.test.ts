import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RpcFailure } from '../../server/utils/errors'

const { flow, session, upstream, authed } = vi.hoisted(() => {
  const store = (data: Record<string, unknown>) => ({
    data,
    update: vi.fn(async function (this: { data: Record<string, unknown> }, changes: Record<string, unknown>) {
      Object.assign(this.data, changes)
    }),
    clear: vi.fn(async function (this: { data: Record<string, unknown> }) {
      this.data = {}
    })
  })
  return { flow: store({}), session: store({}), upstream: { request: vi.fn() }, authed: { request: vi.fn() } }
})

vi.mock('../../server/utils/runtime', () => ({ getRuntime: () => ({ upstream }) }))
vi.mock('../../server/utils/session', () => ({ clientInfoOf: () => ({ clientIp: '10.0.0.1' }), getAppSession: async () => session, getAuthedClient: () => authed }))
vi.mock('../../server/utils/sso-flow', async original => ({
  ...await original<typeof import('../../server/utils/sso-flow')>(),
  getSsoFlow: async () => flow,
  issuerOf: async () => 'https://id.example.com'
}))

const CALLBACK = 'https://app.example.com/cb?code=c1'
const LOGIN = '/login?redirect=%2Foauth2%2Fcontinue'

async function visit(): Promise<string> {
  const handler = (await import('../../server/routes/oauth2/continue.get')).default as unknown as (event: unknown) => Promise<string>
  return handler({})
}

beforeEach(() => {
  vi.stubGlobal('defineEventHandler', (handler: unknown) => handler)
  vi.stubGlobal('sendRedirect', (_event: unknown, target: string) => target)
  flow.data = {}
  session.data = {}
  upstream.request.mockReset().mockResolvedValue({ body: undefined })
  authed.request.mockReset().mockResolvedValue({ redirectTo: CALLBACK })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

function start(request: Record<string, unknown>) {
  flow.data = { request: { clientId: 'app', redirectUri: 'https://app.example.com/cb', state: 's', ...request }, reauth: request.prompt === 'login' }
}

describe('/oauth2/continue', () => {
  it('returns a signed-in user to the app', async () => {
    start({})
    session.data = { rt: 'r1' }
    expect(await visit()).toBe(CALLBACK)
    expect(flow.data).toEqual({})
  })

  it.each([{ prompt: 'login' }, { maxAge: 0 }])('asks a signed-out user to sign in only once for %o', async (request) => {
    start(request)
    expect(await visit()).toBe(LOGIN)
    session.data = { rt: 'fresh' }
    expect(await visit()).toBe(CALLBACK)
    expect(upstream.request).not.toHaveBeenCalled()
    expect(authed.request.mock.calls[0]![1].body).not.toHaveProperty('maxAge')
  })

  it('ends an existing sign-in once for prompt=login, then continues', async () => {
    start({ prompt: 'login' })
    session.data = { rt: 'old' }
    expect(await visit()).toBe(LOGIN)
    expect(upstream.request).toHaveBeenCalledWith(expect.objectContaining({ path: '/api/v1/auth/logout' }), { trusted: true })
    expect(session.data).toEqual({})
    session.data = { rt: 'fresh' }
    expect(await visit()).toBe(CALLBACK)
  })

  it('never shows the sign-in page for prompt=none', async () => {
    start({ prompt: 'none' })
    expect(await visit()).toBe('https://app.example.com/cb?error=login_required&error_description=The+user+is+not+signed+in&state=s&iss=https%3A%2F%2Fid.example.com')
  })

  it('shows an error here when the request has expired or the app is no longer trusted', async () => {
    expect(await visit()).toBe('/sso-error?reason=expired')
    start({})
    session.data = { rt: 'r1' }
    authed.request.mockRejectedValue(new RpcFailure(400, 'not registered', { errorCode: 'invalid_redirect_uri', upstreamBody: { oauth: true } }))
    expect(await visit()).toBe('/sso-error?reason=invalid_redirect_uri')
  })
})
