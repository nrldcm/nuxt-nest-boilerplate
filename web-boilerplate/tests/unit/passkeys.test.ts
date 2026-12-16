import { describe, expect, it } from 'vitest'
import { WebAuthnError } from '@simplewebauthn/browser'
import { handlers } from '../../server/rpc/registry'
import { RpcFailure } from '../../server/utils/errors'
import { passkeyFailureMessage, passkeyProblem } from '../../app/utils/passkey'
import { RpcError } from '../../app/utils/rpc-error'
import { METHOD_HINTS, METHOD_ICONS, METHOD_LABELS } from '../../app/utils/mfa-order'
import { FEATURE_CATALOG } from '../../app/utils/feature-catalog'
import { MFA_METHODS } from '../../shared/types/identity-spec'
import { makeContext, pendingMfa } from './helpers/op-context'

const id = '0b1c2d3e-0000-4000-8000-000000000000'
const credential = { id: 'abc', rawId: 'abc', type: 'public-key' as const, response: { clientDataJSON: 'x' } }

describe('passkey operations', () => {
  it('manage the list with the API, and ask for a step-up to add and to remove', async () => {
    const { ctx, calls } = makeContext()
    await handlers['passkeys.list'](ctx, {})
    await handlers['passkeys.registerOptions'](ctx, {})
    await handlers['passkeys.registerVerify'](ctx, { name: 'Laptop', response: credential })
    await handlers['passkeys.rename'](ctx, { id, name: 'Phone' })
    await handlers['passkeys.remove'](ctx, { id })
    expect(calls.map(c => `${c.method} ${c.path}${c.stepUp ? ' [step-up]' : ''}`)).toEqual([
      'GET /api/v1/auth/passkeys',
      'POST /api/v1/auth/passkeys/register/options [step-up]',
      'POST /api/v1/auth/passkeys/register/verify',
      `PATCH /api/v1/auth/passkeys/${id}`,
      `DELETE /api/v1/auth/passkeys/${id} [step-up]`
    ])
    expect(calls[3]!.body).toEqual({ name: 'Phone' })
  })
})

describe('signing in with a passkey', () => {
  it('keeps the ticket on the server and hands the browser only the options', async () => {
    const { ctx, state } = makeContext({ session: {} })
    const result = await handlers['auth.passkeyOptions'](ctx, {})
    expect(result).toEqual({ options: { challenge: 'abc' } })
    expect(JSON.stringify(result)).not.toContain('server-only-ticket')
    expect(state.data.pk).toMatchObject({ ticket: 'server-only-ticket' })
  })

  it('sends the answer with its ticket once, then signs in', async () => {
    const { ctx, calls, state } = makeContext({ session: { mfa: undefined } })
    const result = await handlers['auth.passkeyLogin'](ctx, { response: credential })
    expect(result).toMatchObject({ status: 'authenticated' })
    expect(calls[0]).toMatchObject({ path: '/api/v1/auth/passkey/login', body: { ticket: 'server-only-ticket', response: credential }, deviceId: expect.any(String) })
    expect(state.data.pk).toBeUndefined()
    await expect(handlers['auth.passkeyLogin'](ctx, { response: credential })).rejects.toMatchObject({ errorCode: 'passkey_expired' })
  })

  it('refuses an answer when no passkey request is open, or it ran out', async () => {
    const none = makeContext({ session: { pk: undefined } })
    await expect(handlers['auth.passkeyLogin'](none.ctx, { response: credential })).rejects.toMatchObject({ status: 400, errorCode: 'passkey_expired' })
    const old = makeContext({ session: { pk: { ticket: 't', exp: 5 } }, now: 10 })
    await expect(handlers['auth.passkeyLogin'](old.ctx, { response: credential })).rejects.toMatchObject({ errorCode: 'passkey_expired' })
    expect(none.calls).toEqual([])
  })

  it('goes on to the second check when the API asks for one', async () => {
    const { ctx, state } = makeContext({
      respond: () => {
        throw new RpcFailure(401, 'A second factor is required', { errorCode: 'mfa_required', upstreamBody: { mfaToken: 'next-token', methods: [{ type: 'totp' }], rememberDeviceDays: 7 } })
      }
    })
    expect(await handlers['auth.passkeyLogin'](ctx, { response: credential })).toEqual({ status: 'mfa_required', methods: [{ type: 'totp' }], trustDays: 7 })
    expect(state.data.mfa).toMatchObject({ token: 'next-token', kind: 'login' })
  })

  it('passes a refused passkey on as it is', async () => {
    const { ctx } = makeContext({ respond: () => {
      throw new RpcFailure(401, 'We could not verify this passkey.', { errorCode: 'passkey_invalid' })
    } })
    await expect(handlers['auth.passkeyLogin'](ctx, { response: credential })).rejects.toMatchObject({ errorCode: 'passkey_invalid' })
  })
})

describe('a passkey as a second factor', () => {
  it('uses the public routes for a sign-in and finishes it', async () => {
    const { ctx, calls } = makeContext()
    expect(await handlers['auth.mfaPasskeyOptions'](ctx, {})).toEqual({ options: { challenge: 'abc' } })
    expect(calls[0]).toMatchObject({ via: 'pub', path: '/api/v1/auth/mfa/passkey/options', body: { mfaToken: 'mfa-secret-token' } })
    expect(await handlers['auth.mfaPasskeyVerify'](ctx, { response: credential, rememberDevice: true })).toMatchObject({ status: 'authenticated' })
    expect(calls[1]).toMatchObject({ path: '/api/v1/auth/mfa/passkey/verify', body: { mfaToken: 'mfa-secret-token', response: credential, rememberDevice: true } })
  })

  it('uses the signed-in routes for a step-up and stores the grant', async () => {
    const { ctx, calls, state } = makeContext({
      session: { mfa: pendingMfa({ kind: 'step_up', context: 'sensitive' }) },
      respond: call => call.path.endsWith('/verify') ? { stepUpToken: 'su', expiresInSeconds: 300 } : { options: { challenge: 'abc' } }
    })
    await handlers['auth.mfaPasskeyOptions'](ctx, {})
    expect(calls[0]).toMatchObject({ via: 'api', path: '/api/v1/auth/step-up/passkey/options' })
    expect(await handlers['auth.mfaPasskeyVerify'](ctx, { response: credential })).toEqual({ status: 'stepped_up', context: 'sensitive' })
    expect(calls[1]).toMatchObject({ path: '/api/v1/auth/step-up/passkey/verify' })
    expect(state.data.su?.sensitive?.token).toBe('su')
    expect(state.data.mfa).toBeUndefined()
  })

  it('refuses when the sign-in did not offer it, and keeps the sign-in after a refused passkey', async () => {
    const none = makeContext({ session: { mfa: pendingMfa({ methods: [{ type: 'totp' }] }) } })
    await expect(handlers['auth.mfaPasskeyOptions'](none.ctx, {})).rejects.toMatchObject({ errorCode: 'mfa_method_unavailable' })
    const refused = makeContext({ respond: () => {
      throw new RpcFailure(401, 'Not verified', { errorCode: 'passkey_not_verified' })
    } })
    await expect(handlers['auth.mfaPasskeyVerify'](refused.ctx, { response: credential })).rejects.toMatchObject({ errorCode: 'passkey_not_verified' })
    expect(refused.state.data.mfa).toBeDefined()
    const dead = makeContext({ respond: () => {
      throw new RpcFailure(401, 'Gone', { errorCode: 'mfa_invalid' })
    } })
    await expect(handlers['auth.mfaPasskeyVerify'](dead.ctx, { response: credential })).rejects.toBeDefined()
  })
})

describe('what the person reads', () => {
  it('has a label, hint, icon and feature text for passkeys', () => {
    expect(MFA_METHODS).toContain('passkey')
    expect(METHOD_LABELS.passkey).toBe('Passkey')
    expect(METHOD_HINTS.passkey).toBeTruthy()
    expect(METHOD_ICONS.passkey).toMatch(/^i-lucide-/)
    for (const key of ['auth.passkey', 'mfa.passkey']) {
      expect(FEATURE_CATALOG[key]?.label).toBeTruthy()
      expect(FEATURE_CATALOG[key]?.off).not.toMatch(/\b(rp|webauthn|api)\b/i)
    }
  })

  const abort = new WebAuthnError({ message: 'x', code: 'ERROR_CEREMONY_ABORTED', cause: new Error('x') })
  const denied = Object.assign(new Error('The operation either timed out or was not allowed.'), { name: 'NotAllowedError' })

  it('says nothing for a prompt that another one replaced', () => {
    expect(passkeyProblem(abort, 'sign-in').kind).toBe('aborted')
    expect(passkeyFailureMessage(abort, 'sign-in')).toBeNull()
  })

  it('explains a cancelled prompt for each step, and stays quiet for background autofill', () => {
    expect(passkeyFailureMessage(denied, 'add')).toContain('was not added')
    expect(passkeyFailureMessage(denied, 'sign-in')).toContain('cancelled')
    expect(passkeyFailureMessage(denied, 'verify')).toContain('another way below')
    expect(passkeyFailureMessage(denied, 'sign-in', { quiet: true })).toBeNull()
    const wrapped = new WebAuthnError({ message: 'x', code: 'ERROR_PASSTHROUGH_SEE_CAUSE_PROPERTY', cause: denied })
    expect(passkeyProblem(wrapped, 'add').kind).toBe('cancelled')
  })

  it('explains an existing passkey, an unsafe address and a device that cannot do it', () => {
    expect(passkeyProblem(new WebAuthnError({ message: 'x', code: 'ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED', cause: new Error() }), 'add').message).toContain('already has a passkey')
    expect(passkeyProblem(new WebAuthnError({ message: 'x', code: 'ERROR_INVALID_DOMAIN', cause: new Error() }), 'sign-in').message).toContain('web address')
    expect(passkeyProblem(new WebAuthnError({ message: 'x', code: 'ERROR_AUTHENTICATOR_MISSING_USER_VERIFICATION_SUPPORT', cause: new Error() }), 'add').message).toContain('fingerprint, face or PIN')
    expect(passkeyProblem(Object.assign(new Error('x'), { name: 'SecurityError' }), 'add').kind).toBe('insecure')
    expect(passkeyProblem(new Error('boom'), 'add')).toEqual({ kind: 'other', message: 'The passkey could not be added. Try again.' })
  })

  it('uses the server words, and plain ones for an unknown passkey on sign-in', () => {
    expect(passkeyFailureMessage(new RpcError(401, 'We could not verify this passkey.', { errorCode: 'passkey_invalid' }), 'sign-in')).toBe('We could not verify this passkey.')
    expect(passkeyFailureMessage(new RpcError(401, 'x', { errorCode: 'passkey_unknown' }), 'sign-in')).toContain('not saved for any account')
    expect(passkeyFailureMessage(new RpcError(401, 'This passkey is not registered for your account.', { errorCode: 'passkey_unknown' }), 'verify')).toContain('not registered')
  })
})
