import { describe, expect, it } from 'vitest'
import { handlers } from '../../server/rpc/registry'
import { RpcFailure } from '../../server/utils/errors'
import { ALL_METHODS, makeContext, pendingMfa, type RecordedCall } from './helpers/op-context'

const id = '0b1c2d3e-0000-4000-8000-000000000000'
const pw = 'Sup3r-Secret-Passw0rd!'
const mfaRequired = new RpcFailure(401, 'MFA required', {
  errorCode: 'mfa_required',
  upstreamBody: { errorCode: 'mfa_required', mfaToken: 'secret-mfa-token', methods: ALL_METHODS }
})

function failWith(error: RpcFailure) {
  return (call: RecordedCall) => {
    if (call.path.endsWith('/auth/login')) throw error
    return undefined
  }
}

describe('auth.login with MFA', () => {
  it('keeps the mfaToken in the session and only returns the methods', async () => {
    const { ctx, state } = makeContext({ respond: failWith(mfaRequired), session: {} })
    const result = await handlers['auth.login'](ctx, { email: 'a@b.co', password: pw })
    expect(result).toEqual({ status: 'mfa_required', methods: ALL_METHODS, trustDays: 0 })
    expect(JSON.stringify(result)).not.toContain('secret-mfa-token')
    expect(state.data.mfa).toMatchObject({ token: 'secret-mfa-token', kind: 'login', context: 'login' })
    expect(state.data.at).toBeUndefined()
  })

  it('sends the device cookie and returns the user when no second factor is needed', async () => {
    const { ctx, calls, state } = makeContext({ session: {} })
    const result = await handlers['auth.login'](ctx, { email: 'a@b.co', password: pw })
    expect(result).toEqual({ status: 'authenticated', me: { id: 'me' } })
    expect(calls[0]).toMatchObject({ path: '/api/v1/auth/login', deviceId: 'device-id-cookie-value-0123456789abcdef' })
    expect(state.data.at).toBe('at')
  })

  it('rethrows other failures untouched', async () => {
    const bad = new RpcFailure(401, 'Invalid credentials')
    const { ctx } = makeContext({ respond: failWith(bad), session: {} })
    await expect(handlers['auth.login'](ctx, { email: 'a@b.co', password: pw })).rejects.toBe(bad)
  })
})

describe('MFA challenge and verify', () => {
  it('sends the stored token, never one from the browser', async () => {
    const { ctx, calls } = makeContext()
    await handlers['auth.mfaChallenge'](ctx, { method: 'sms' })
    expect(calls[0]).toMatchObject({ via: 'pub', path: '/api/v1/auth/mfa/challenge', body: { mfaToken: 'mfa-secret-token', method: 'sms' }, device: true })
  })

  it('uses the authenticated step-up challenge endpoint for a step-up verification', async () => {
    const { ctx, calls } = makeContext({ session: { mfa: pendingMfa({ kind: 'step_up', context: 'sensitive' }) } })
    await handlers['auth.mfaChallenge'](ctx, { method: 'email' })
    expect(calls[0]).toMatchObject({ via: 'api', path: '/api/v1/auth/step-up/challenge', body: { mfaToken: 'mfa-secret-token', method: 'email' } })
  })

  it('refuses a method the sign-in did not offer', async () => {
    const { ctx, calls } = makeContext({ session: { mfa: pendingMfa({ methods: [{ type: 'totp' }] }) } })
    await expect(handlers['auth.mfaChallenge'](ctx, { method: 'sms' })).rejects.toMatchObject({ errorCode: 'mfa_method_unavailable' })
    expect(calls).toHaveLength(0)
  })

  it('refuses when there is no pending verification or it expired', async () => {
    const none = makeContext({ session: { mfa: undefined } })
    await expect(handlers['auth.mfaVerify'](none.ctx, { method: 'totp', code: '123456' })).rejects.toMatchObject({ errorCode: 'mfa_session_expired' })
    const expired = makeContext({ now: 10, session: { mfa: pendingMfa({ exp: 5 }) } })
    await expect(handlers['auth.mfaChallenge'](expired.ctx, { method: 'email' })).rejects.toMatchObject({ errorCode: 'mfa_session_expired' })
  })

  it('completes a login: stores tokens, forgets the pending MFA, returns the user', async () => {
    const { ctx, calls, state } = makeContext()
    const result = await handlers['auth.mfaVerify'](ctx, { method: 'totp', code: '123456', rememberDevice: true })
    expect(result).toEqual({ status: 'authenticated', me: { id: 'me' } })
    expect(calls[0]).toMatchObject({ via: 'trusted', path: '/api/v1/auth/mfa/verify', body: { mfaToken: 'mfa-secret-token', method: 'totp', code: '123456', rememberDevice: true } })
    expect(state.data.mfa).toBeUndefined()
    expect(state.data.at).toBe('at')
  })

  it('stores the step-up token server-side for a step-up verification', async () => {
    const { ctx, calls, state } = makeContext({ session: { mfa: pendingMfa({ kind: 'step_up', context: 'sensitive' }) } })
    const result = await handlers['auth.mfaVerify'](ctx, { method: 'totp', code: '123456' })
    expect(result).toEqual({ status: 'stepped_up', context: 'sensitive' })
    expect(calls[0]).toMatchObject({ via: 'api', path: '/api/v1/auth/step-up/verify' })
    expect(JSON.stringify(result)).not.toContain('su-token')
    expect(state.data.su?.sensitive?.token).toBe('su-token')
    expect(state.data.mfa).toBeUndefined()
  })

  it('keeps the pending MFA after a wrong code but drops it when the API says it died', async () => {
    const wrong = makeContext({ respond: () => {
      throw new RpcFailure(401, 'bad', { errorCode: 'mfa_invalid' })
    } })
    await expect(handlers['auth.mfaVerify'](wrong.ctx, { method: 'totp', code: '123456' })).rejects.toMatchObject({ errorCode: 'mfa_invalid' })
    expect(wrong.state.data.mfa).toBeDefined()

    const dead = makeContext({ respond: () => {
      throw new RpcFailure(401, 'gone', { errorCode: 'invalid_token' })
    } })
    await expect(handlers['auth.mfaVerify'](dead.ctx, { method: 'totp', code: '123456' })).rejects.toBeInstanceOf(RpcFailure)
    expect(dead.state.data.mfa).toBeUndefined()
  })
})

describe('step-up', () => {
  it('stores the token when the policy needs nothing', async () => {
    const { ctx, state } = makeContext({ session: {}, respond: () => ({ stepUpToken: 'direct' }) })
    expect(await handlers['auth.stepUpStart'](ctx, { context: 'sensitive' })).toEqual({ required: false })
    expect(state.data.su?.sensitive?.token).toBe('direct')
  })

  it('keeps the mfaToken server-side and returns only the methods', async () => {
    const { ctx, state } = makeContext({ session: {}, respond: () => ({ mfaToken: 'step-secret', methods: [{ type: 'email', target: 'n•••@x.co' }] }) })
    const result = await handlers['auth.stepUpStart'](ctx, { context: 'sensitive' })
    expect(result).toEqual({ required: true, context: 'sensitive', methods: [{ type: 'email', target: 'n•••@x.co' }] })
    expect(JSON.stringify(result)).not.toContain('step-secret')
    expect(state.data.mfa).toMatchObject({ kind: 'step_up', context: 'sensitive', token: 'step-secret' })
  })

  it('treats a null token as nothing required', async () => {
    const { ctx } = makeContext({ respond: () => ({ stepUpToken: null }) })
    expect(await handlers['auth.stepUpStart'](ctx, { context: 'sensitive' })).toEqual({ required: false })
  })

  it.each([
    ['auth.changePassword', { currentPassword: pw, newPassword: `${pw}2` }],
    ['auth.mfaEnroll', {}],
    ['auth.mfaConfirm', { code: '123456' }],
    ['auth.mfaRecoveryCodes', {}],
    ['auth.mfaDisable', {}],
    ['auth.emailStart', { email: 'new@b.co' }],
    ['auth.phoneStart', { phone: '+639171234567' }],
    ['auth.identityUnlink', { id }],
    ['users.resetPassword', { id, newPassword: pw }],
    ['users.delete', { id }],
    ['recovery.approve', { id }]
  ] as const)('%s asks for the sensitive step-up token', async (name, input) => {
    const { ctx, calls } = makeContext()
    await (handlers[name] as (c: typeof ctx, i: unknown) => Promise<unknown>)(ctx, input)
    expect(calls.find(call => call.via === 'api')).toMatchObject({ stepUp: 'sensitive' })
  })

  it('does not ask for step-up on ordinary reads and approvals', async () => {
    const { ctx, calls } = makeContext()
    await handlers['users.approve'](ctx, { id, roleIds: [id] })
    await handlers['recovery.reject'](ctx, { id })
    await handlers['notifications.counts'](ctx, {})
    expect(calls.every(call => call.stepUp === undefined)).toBe(true)
  })
})

describe('sign-up, password reset and recovery', () => {
  const turnstile = { siteKey: 's', secretKey: 'k' }

  it.each([
    ['auth.signup', { email: 'a@b.co', password: pw, firstName: 'A', lastName: 'B' }],
    ['auth.forgotPassword', { email: 'a@b.co' }],
    ['auth.recoveryRequest', { reason: 'I lost my phone and codes' }]
  ] as const)('%s requires the human check when Turnstile is on and never reaches the API without it', async (name, input) => {
    const { ctx, calls } = makeContext({ turnstile })
    await expect((handlers[name] as (c: typeof ctx, i: unknown) => Promise<unknown>)(ctx, input)).rejects.toMatchObject({ errorCode: 'turnstile_failed' })
    expect(calls).toHaveLength(0)
  })

  it('strips the Turnstile token before the API call', async () => {
    const { ctx, calls } = makeContext()
    await handlers['auth.signup'](ctx, { email: 'a@b.co', password: pw, firstName: 'A', lastName: 'B', turnstileToken: 'tok' })
    expect(calls[0]!.body).toEqual({ email: 'a@b.co', password: pw, firstName: 'A', lastName: 'B' })
  })

  it('rate limits per scope without leaking whether an email exists', async () => {
    const { ctx, calls } = makeContext({ limiterAllowed: false })
    await expect(handlers['auth.forgotPassword'](ctx, { email: 'a@b.co' })).rejects.toMatchObject({ status: 429, errorCode: 'rate_limited', details: { retryAfter: 7 } })
    expect(calls).toHaveLength(0)
  })

  it('passes a 503 feature_disabled from the API through unchanged', async () => {
    const off = new RpcFailure(503, 'Sign-up is temporarily unavailable', { errorCode: 'feature_disabled', details: { feature: 'auth.signup' } })
    const { ctx } = makeContext({ respond: () => {
      throw off
    } })
    await expect(handlers['auth.signup'](ctx, { email: 'a@b.co', password: pw, firstName: 'A', lastName: 'B' })).rejects.toBe(off)
  })

  it('the recovery request uses the stored mfaToken and clears it afterwards', async () => {
    const { ctx, calls, state } = makeContext()
    await handlers['auth.recoveryRequest'](ctx, { reason: 'I lost my phone and codes' })
    expect(calls[0]).toMatchObject({ path: '/api/v1/auth/recovery/request', body: { mfaToken: 'mfa-secret-token', reason: 'I lost my phone and codes' } })
    expect(state.data.mfa).toBeUndefined()
  })

  it('recovery is refused outside a login MFA', async () => {
    const { ctx, calls } = makeContext({ session: { mfa: pendingMfa({ kind: 'step_up' }) } })
    await expect(handlers['auth.recoveryRequest'](ctx, { reason: 'I lost my phone and codes' })).rejects.toMatchObject({ errorCode: 'mfa_session_expired' })
    expect(calls).toHaveLength(0)
  })
})

describe('social login', () => {
  it('keeps state and provider in the sealed flow cookie, never exposes them', async () => {
    const { ctx, calls, state } = makeContext({ session: {} })
    const result = await handlers['auth.oauthStart'](ctx, { provider: 'google', intent: 'login', redirect: '/users' })
    expect(result.authorizationUrl).toMatch(/^https:\/\/accounts\.example\.com\//)
    expect(calls[0]).toMatchObject({ via: 'pub', body: { redirectUri: 'http://localhost:3001/auth/oauth/google/callback', intent: 'login' } })
    expect(state.oauth).toEqual([{ state: 'abcdefghijklmnop1234', provider: 'google', intent: 'login', redirect: '/users' }])
  })

  it('linking is authenticated and needs step-up', async () => {
    const { ctx, calls } = makeContext()
    await handlers['auth.oauthStart'](ctx, { provider: 'facebook', intent: 'link' })
    expect(calls[0]).toMatchObject({ via: 'api', stepUp: 'sensitive' })
  })

  it('refuses an authorization URL without a state', async () => {
    const { ctx } = makeContext({ respond: () => ({ authorizationUrl: 'https://accounts.example.com/o/auth' }) })
    await expect(handlers['auth.oauthStart'](ctx, { provider: 'google', intent: 'login' })).rejects.toMatchObject({ errorCode: 'upstream_invalid' })
  })
})

describe('settings, approvals and notifications ops', () => {
  it('forwards approvals without the path id in the body', async () => {
    const { ctx, calls } = makeContext()
    await handlers['users.approve'](ctx, { id, roleIds: [id], department: 'ops' })
    await handlers['users.reject'](ctx, { id, reason: 'no' })
    expect(calls[0]).toMatchObject({ method: 'POST', path: `/api/v1/users/${id}/approve`, body: { roleIds: [id], department: 'ops' } })
    expect(calls[1]).toMatchObject({ method: 'POST', path: `/api/v1/users/${id}/reject`, body: { reason: 'no' } })
  })

  it('saves settings with PUT and the partial body', async () => {
    const { ctx, calls } = makeContext()
    await handlers['settings.update'](ctx, { features: { 'auth.signup': { enabled: false } }, signup: { enabled: true } })
    expect(calls[0]).toMatchObject({ method: 'PUT', path: '/api/v1/settings', body: { features: { 'auth.signup': { enabled: false } }, signup: { enabled: true } } })
  })

  it('uses PATCH for read and archive and POST for bulk', async () => {
    const { ctx, calls } = makeContext()
    await handlers['notifications.patch'](ctx, { id, read: true })
    await handlers['notifications.bulk'](ctx, { ids: [id], action: 'delete' })
    expect(calls[0]).toMatchObject({ method: 'PATCH', path: `/api/v1/notifications/${id}`, body: { read: true } })
    expect(calls[1]).toMatchObject({ method: 'POST', path: '/api/v1/notifications/bulk', body: { ids: [id], action: 'delete' } })
  })

  it('saves security settings with one PUT, which answers with the new settings', async () => {
    const { ctx, calls } = makeContext()
    await handlers['auth.securitySettingsUpdate'](ctx, { newDeviceAlerts: false, notificationPreferences: { security: { email: false } } })
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ method: 'PUT', path: '/api/v1/auth/security-settings', body: { newDeviceAlerts: false, notificationPreferences: { security: { email: false } } } })
  })

  it('reads the public status without a session', async () => {
    const { ctx, calls } = makeContext({ session: {} })
    await handlers['status.get'](ctx, {})
    expect(calls[0]).toMatchObject({ via: 'pub', path: '/api/v1/status' })
  })
})

describe('change email', () => {
  it('starts on the email endpoint with the new address', async () => {
    const { ctx, calls } = makeContext()
    await handlers['auth.emailStart'](ctx, { email: 'new@b.co' })
    expect(calls[0]).toMatchObject({ method: 'POST', path: '/api/v1/auth/email/change', body: { email: 'new@b.co' }, stepUp: 'sensitive' })
  })

  it('verifies on the verify endpoint without asking for step-up again', async () => {
    const { ctx, calls } = makeContext()
    await handlers['auth.emailVerify'](ctx, { email: 'new@b.co', code: '123456' })
    expect(calls[0]).toMatchObject({ method: 'POST', path: '/api/v1/auth/email/change/verify', body: { email: 'new@b.co', code: '123456' } })
    expect(calls[0]!.stepUp).toBeUndefined()
  })
})

describe('approve on another device', () => {
  const OTHERS = [{ type: 'totp' as const }]

  it('starts the request with the stored token, on the public endpoint for a login, and returns only the number', async () => {
    const { ctx, calls } = makeContext()
    const result = await handlers['auth.approveStart'](ctx, {})
    expect(result).toEqual({ number: 47, expiresInSeconds: 120, pollAfterSeconds: 2 })
    expect(calls).toEqual([expect.objectContaining({ via: 'pub', method: 'POST', path: '/api/v1/auth/mfa/approve/start', body: { mfaToken: 'mfa-secret-token' } })])
  })

  it('uses the authenticated endpoint for a step-up', async () => {
    const { ctx, calls } = makeContext({ session: { mfa: pendingMfa({ kind: 'step_up', context: 'sensitive' }) } })
    await handlers['auth.approveStart'](ctx, {})
    expect(calls[0]).toMatchObject({ via: 'api', path: '/api/v1/auth/step-up/approve/start' })
  })

  it('refuses when the sign-in did not offer it, or when nothing is pending', async () => {
    const { ctx } = makeContext({ session: { mfa: pendingMfa({ methods: OTHERS }) } })
    await expect(handlers['auth.approveStart'](ctx, {})).rejects.toMatchObject({ errorCode: 'mfa_method_unavailable' })
    const none = makeContext({ session: { mfa: undefined } })
    await expect(handlers['auth.approveStatus'](none.ctx, {})).rejects.toMatchObject({ errorCode: 'mfa_session_expired' })
  })

  it('reports a pending request with the number and nothing else', async () => {
    const { ctx, calls } = makeContext({ respond: () => ({ status: 'pending', number: 47, expiresInSeconds: 80, pollAfterSeconds: 2, tokens: { accessToken: 'leak' }, code: '123456' }) })
    const result = await handlers['auth.approveStatus'](ctx, { rememberDevice: true })
    expect(result).toEqual({ status: 'pending', number: 47, expiresInSeconds: 80 })
    expect(calls[0]).toMatchObject({ path: '/api/v1/auth/mfa/approve/status', body: { mfaToken: 'mfa-secret-token', rememberDevice: true }, deviceId: 'device-id-cookie-value-0123456789abcdef' })
  })

  it.each(['denied', 'blocked', 'expired'])('passes on %s and keeps the other methods possible', async (status) => {
    const { ctx, state } = makeContext({ respond: () => ({ status }) })
    expect(await handlers['auth.approveStatus'](ctx, {})).toEqual({ status })
    expect(state.data.mfa).toBeDefined()
  })

  it('finishes the login when approved: stores the tokens, forgets the pending sign-in and returns the user', async () => {
    const { ctx, state } = makeContext({ session: { mfa: pendingMfa() }, respond: call => call.path.endsWith('/auth/me') ? { id: 'me' } : { status: 'approved', tokens: { accessToken: 'new-at', refreshToken: 'new-rt', expiresIn: 900, tokenType: 'Bearer' } } })
    expect(await handlers['auth.approveStatus'](ctx, {})).toEqual({ status: 'authenticated', me: { id: 'me' } })
    expect(state.data.mfa).toBeUndefined()
    expect(state.data.at).toBe('new-at')
  })

  it('stores the step-up token server-side when a step-up is approved', async () => {
    const { ctx, state } = makeContext({ session: { mfa: pendingMfa({ kind: 'step_up', context: 'sensitive' }) }, respond: () => ({ status: 'approved', stepUpToken: 'su-secret', stepUpExpiresInSeconds: 300 }) })
    const result = await handlers['auth.approveStatus'](ctx, {})
    expect(result).toEqual({ status: 'stepped_up', context: 'sensitive' })
    expect(JSON.stringify(result)).not.toContain('su-secret')
    expect(state.data.su?.sensitive?.token).toBe('su-secret')
    expect(state.data.mfa).toBeUndefined()
  })

  it('answers a request with the id in the path and only the number in the body', async () => {
    const { ctx, calls } = makeContext()
    await handlers['approvals.approve'](ctx, { id, number: 47 })
    await handlers['approvals.deny'](ctx, { id })
    await handlers['approvals.block'](ctx, { id })
    await handlers['approvals.pending'](ctx, {})
    expect(calls.map(call => [call.method, call.path, call.body])).toEqual([
      ['POST', `/api/v1/auth/approvals/${id}/approve`, { number: 47 }],
      ['POST', `/api/v1/auth/approvals/${id}/deny`, undefined],
      ['POST', `/api/v1/auth/approvals/${id}/block`, undefined],
      ['GET', '/api/v1/auth/approvals/pending', undefined]
    ])
  })
})
