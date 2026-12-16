import type { OpName, OpOutputs, OpParsed } from '../../shared/rpc/contract'
import type { Me } from '../../shared/types/api'
import type { ApprovalProgress, ApprovalStarted, MfaChallenge, PasskeyOptions, StepUpContext } from '../../shared/types/identity-spec'
import { parseStepUpAction } from '../../shared/types/step-up-actions'
import { storeTokens } from '../utils/authed-client'
import { RpcFailure } from '../utils/errors'
import { dropPendingWhenDead, pendingFromBody, pendingFromFailure, readPending, requirePending } from '../utils/mfa-session'
import { stateFromAuthorizationUrl } from '../utils/oauth-flow'
import type { TokenPair } from '../utils/token-refresher'
import type { OpContext } from './context'
import { systemHandlers } from './system-console'

type Handlers = { [K in OpName]: (ctx: OpContext, input: OpParsed<K>) => Promise<OpOutputs[K]> }

const V1 = '/api/v1'
/** A heartbeat is only sent while the access token has at least this long to live (so it never triggers a refresh). */
const HEARTBEAT_MIN_TOKEN_LIFE_MS = 10_000

function omit<T extends object, K extends keyof T>(value: T, ...keys: K[]): Omit<T, K> {
  return Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key as K))) as Omit<T, K>
}

async function discard(promise: Promise<unknown>): Promise<undefined> {
  await promise
  return undefined
}

function throttle(ctx: OpContext, scope: string): void {
  const limit = ctx.runtime.loginLimiter.consume(`${scope}:${ctx.clientIp ?? 'unknown'}`)
  if (!limit.allowed) {
    throw new RpcFailure(429, `Too many attempts. Try again in ${limit.retryAfterSeconds} seconds.`, { errorCode: 'rate_limited', details: { retryAfter: limit.retryAfterSeconds } })
  }
}

async function openSession(ctx: OpContext, pair: TokenPair): Promise<Me> {
  await ctx.session.clear()
  await storeTokens(ctx.session, pair, ctx.now())
  return ctx.api<Me>({ method: 'GET', path: `${V1}/auth/me` })
}

function assertOffered(pending: { methods: { type: string }[] }, method: string): void {
  if (!pending.methods.some(option => option.type === method)) {
    throw new RpcFailure(400, 'That method is not available for this sign-in.', { errorCode: 'mfa_method_unavailable' })
  }
}

/** The API keeps a passkey challenge for two minutes: the ticket is dropped here a little sooner. */
const PASSKEY_TICKET_MS = 115_000

function takeTicket(ctx: OpContext): string {
  const held = ctx.session.data.pk
  if (!held || held.exp <= ctx.now()) {
    throw new RpcFailure(400, 'The passkey request ran out of time. Try again.', { errorCode: 'passkey_expired' })
  }
  return held.ticket
}

/** What the waiting screen may learn: never tokens, never the code. */
function approvalProgress(result: { status?: unknown, number?: unknown, expiresInSeconds?: unknown }): ApprovalProgress {
  if (result.status === 'pending' && typeof result.number === 'number' && typeof result.expiresInSeconds === 'number') {
    return { status: 'pending', number: result.number, expiresInSeconds: result.expiresInSeconds }
  }
  if (result.status === 'denied' || result.status === 'blocked' || result.status === 'expired') return { status: result.status }
  throw new RpcFailure(502, 'The API returned an unexpected approval answer.', { errorCode: 'upstream_invalid' })
}

export const handlers: Handlers = {
  'auth.login': async (ctx, input) => {
    const limit = ctx.runtime.loginLimiter.consume(ctx.clientIp ?? 'unknown')
    if (!limit.allowed) {
      throw new RpcFailure(429, `Too many sign-in attempts. Try again in ${limit.retryAfterSeconds} seconds.`, { errorCode: 'rate_limited' })
    }
    await ctx.human(input.turnstileToken, 'login')
    try {
      const { body } = await ctx.runtime.upstream.request(
        { method: 'POST', path: `${V1}/auth/login`, body: omit(input, 'turnstileToken'), clientIp: ctx.clientIp, userAgent: ctx.userAgent, edge: ctx.edge, deviceId: ctx.deviceId() },
        { trusted: true }
      )
      return { status: 'authenticated', me: await openSession(ctx, body as TokenPair) }
    } catch (error) {
      const pending = pendingFromFailure(error, ctx.now())
      if (!pending) throw error
      await ctx.session.clear()
      await ctx.session.update({ mfa: pending })
      return { status: 'mfa_required', methods: pending.methods, trustDays: pending.trustDays ?? 0 }
    }
  },
  'auth.logout': async (ctx) => {
    const refreshToken = ctx.session.data.rt
    await ctx.session.clear()
    if (refreshToken) {
      await ctx.runtime.upstream.request(
        { method: 'POST', path: `${V1}/auth/logout`, body: { refreshToken }, clientIp: ctx.clientIp, userAgent: ctx.userAgent, edge: ctx.edge },
        { trusted: true }
      ).catch(() => undefined)
    }
    return undefined
  },
  'auth.me': ctx => ctx.api({ method: 'GET', path: `${V1}/auth/me` }),
  'auth.logoutAll': async (ctx) => {
    await ctx.api({ method: 'POST', path: `${V1}/auth/logout-all` })
    await ctx.session.clear()
    return undefined
  },
  'auth.changePassword': async (ctx, input) => {
    await ctx.api({ method: 'POST', path: `${V1}/auth/change-password`, body: input, stepUp: 'sensitive' })
    await ctx.session.clear()
    return undefined
  },
  'auth.mfaStatus': ctx => ctx.api({ method: 'GET', path: `${V1}/auth/mfa` }),
  'auth.mfaEnroll': ctx => ctx.api({ method: 'POST', path: `${V1}/auth/mfa/enroll`, stepUp: 'sensitive' }),
  'auth.mfaConfirm': (ctx, input) => ctx.api({ method: 'POST', path: `${V1}/auth/mfa/confirm`, body: input, stepUp: 'sensitive' }),
  'auth.mfaRecoveryCodes': ctx => ctx.api({ method: 'POST', path: `${V1}/auth/mfa/recovery-codes`, stepUp: 'sensitive' }),
  'auth.mfaDisable': ctx => discard(ctx.api({ method: 'DELETE', path: `${V1}/auth/mfa`, stepUp: 'sensitive' })),
  'auth.signup': async (ctx, input) => {
    throttle(ctx, 'signup')
    await ctx.human(input.turnstileToken, 'signup')
    return ctx.pub({ method: 'POST', path: `${V1}/auth/signup`, body: omit(input, 'turnstileToken') })
  },
  'auth.verifyEmail': (ctx, input) => discard(ctx.pub({ method: 'POST', path: `${V1}/auth/email/verify`, body: input })),
  'auth.resendVerification': ctx => discard(ctx.api({ method: 'POST', path: `${V1}/auth/email/resend-verification` })),
  'auth.forgotPassword': async (ctx, input) => {
    throttle(ctx, 'forgot')
    await ctx.human(input.turnstileToken, 'forgot')
    return ctx.pub({ method: 'POST', path: `${V1}/auth/password/forgot`, body: { email: input.email } })
  },
  'auth.resetPassword': async (ctx, input) => {
    throttle(ctx, 'reset')
    return discard(ctx.pub({ method: 'POST', path: `${V1}/auth/password/reset`, body: input }))
  },
  'auth.oauthProviders': ctx => ctx.pub({ method: 'GET', path: `${V1}/auth/oauth/providers` }),
  'auth.oauthStart': async (ctx, input) => {
    const path = `${V1}/auth/oauth/${input.provider}/start`
    const body = { redirectUri: `${ctx.origin()}/auth/oauth/${input.provider}/callback`, intent: input.intent }
    const started = input.intent === 'link'
      ? await ctx.api<{ authorizationUrl: string }>({ method: 'POST', path, body, stepUp: 'sensitive' })
      : await ctx.pub<{ authorizationUrl: string }>({ method: 'POST', path, body })
    const state = stateFromAuthorizationUrl(started.authorizationUrl)
    if (!state) throw new RpcFailure(502, 'The sign-in provider returned an invalid address.', { errorCode: 'upstream_invalid' })
    await ctx.beginOAuth({ state, provider: input.provider, intent: input.intent, redirect: input.redirect })
    return { authorizationUrl: started.authorizationUrl }
  },
  'auth.identities': ctx => ctx.api({ method: 'GET', path: `${V1}/auth/identities` }),
  'auth.identityUnlink': (ctx, input) => discard(ctx.api({ method: 'DELETE', path: `${V1}/auth/identities/${input.id}`, stepUp: 'sensitive' })),
  'auth.mfaPending': async (ctx) => {
    const pending = readPending(ctx.session, ctx.now())
    return pending ? { kind: pending.kind, context: pending.context, methods: pending.methods, trustDays: pending.trustDays ?? 0 } : null
  },
  'auth.mfaCancel': async (ctx) => {
    await ctx.session.update({ mfa: undefined })
    return undefined
  },
  'auth.mfaChallenge': async (ctx, input) => {
    const pending = requirePending(ctx.session, ctx.now())
    assertOffered(pending, input.method)
    const body = { mfaToken: pending.token, method: input.method }
    try {
      return pending.kind === 'login'
        ? await ctx.pub<MfaChallenge>({ method: 'POST', path: `${V1}/auth/mfa/challenge`, body, device: true })
        : await ctx.api<MfaChallenge>({ method: 'POST', path: `${V1}/auth/step-up/challenge`, body })
    } catch (error) {
      await dropPendingWhenDead(ctx.session, error)
      throw error
    }
  },
  'auth.mfaVerify': async (ctx, input) => {
    const pending = requirePending(ctx.session, ctx.now())
    assertOffered(pending, input.method)
    const credentials = { mfaToken: pending.token, method: input.method, code: input.code }
    try {
      if (pending.kind === 'login') {
        const { body } = await ctx.runtime.upstream.request({
          method: 'POST',
          path: `${V1}/auth/mfa/verify`,
          body: input.rememberDevice === undefined ? credentials : { ...credentials, rememberDevice: input.rememberDevice },
          clientIp: ctx.clientIp, userAgent: ctx.userAgent, edge: ctx.edge,
          deviceId: ctx.deviceId()
        }, { trusted: true })
        return { status: 'authenticated', me: await openSession(ctx, body as TokenPair) }
      }
      const granted = await ctx.api<{ stepUpToken: string, expiresInSeconds: number }>({ method: 'POST', path: `${V1}/auth/step-up/verify`, body: credentials })
      const context = pending.context as StepUpContext
      await ctx.session.update({
        mfa: undefined,
        su: { ...ctx.session.data.su, [context]: { token: granted.stepUpToken, exp: ctx.now() + Math.max(granted.expiresInSeconds - 5, 1) * 1000 } }
      })
      return { status: 'stepped_up', context }
    } catch (error) {
      await dropPendingWhenDead(ctx.session, error)
      throw error
    }
  },
  'passkeys.list': ctx => ctx.api({ method: 'GET', path: `${V1}/auth/passkeys` }),
  'passkeys.registerOptions': ctx => ctx.api({ method: 'POST', path: `${V1}/auth/passkeys/register/options`, stepUp: 'sensitive' }),
  'passkeys.registerVerify': (ctx, input) => ctx.api({ method: 'POST', path: `${V1}/auth/passkeys/register/verify`, body: input }),
  'passkeys.rename': (ctx, input) => ctx.api({ method: 'PATCH', path: `${V1}/auth/passkeys/${input.id}`, body: { name: input.name } }),
  'passkeys.remove': (ctx, input) => discard(ctx.api({ method: 'DELETE', path: `${V1}/auth/passkeys/${input.id}`, stepUp: 'sensitive' })),
  'auth.passkeyOptions': async (ctx) => {
    throttle(ctx, 'passkey')
    const started = await ctx.pub<{ ticket: string, options: PasskeyOptions['options'] }>({ method: 'POST', path: `${V1}/auth/passkey/options`, body: {} })
    if (typeof started.ticket !== 'string' || !started.options) throw new RpcFailure(502, 'The API returned an unexpected passkey answer.', { errorCode: 'upstream_invalid' })
    // The ticket stays on the server: only the options go to the browser, and the answer is matched with the ticket here.
    await ctx.session.update({ pk: { ticket: started.ticket, exp: ctx.now() + PASSKEY_TICKET_MS } })
    return { options: started.options }
  },
  'auth.passkeyLogin': async (ctx, input) => {
    throttle(ctx, 'passkey')
    const ticket = takeTicket(ctx)
    await ctx.session.update({ pk: undefined })
    try {
      const { body } = await ctx.runtime.upstream.request(
        {
          method: 'POST',
          path: `${V1}/auth/passkey/login`,
          body: input.rememberDevice === undefined ? { ticket, response: input.response } : { ticket, response: input.response, rememberDevice: input.rememberDevice },
          clientIp: ctx.clientIp, userAgent: ctx.userAgent, edge: ctx.edge,
          deviceId: ctx.deviceId()
        },
        { trusted: true }
      )
      return { status: 'authenticated', me: await openSession(ctx, body as TokenPair) }
    } catch (error) {
      const pending = pendingFromFailure(error, ctx.now())
      if (!pending) throw error
      await ctx.session.clear()
      await ctx.session.update({ mfa: pending })
      return { status: 'mfa_required', methods: pending.methods, trustDays: pending.trustDays ?? 0 }
    }
  },
  'auth.mfaPasskeyOptions': async (ctx) => {
    const pending = requirePending(ctx.session, ctx.now())
    assertOffered(pending, 'passkey')
    const body = { mfaToken: pending.token }
    try {
      return pending.kind === 'login'
        ? await ctx.pub<PasskeyOptions>({ method: 'POST', path: `${V1}/auth/mfa/passkey/options`, body, device: true })
        : await ctx.api<PasskeyOptions>({ method: 'POST', path: `${V1}/auth/step-up/passkey/options`, body })
    } catch (error) {
      await dropPendingWhenDead(ctx.session, error)
      throw error
    }
  },
  'auth.mfaPasskeyVerify': async (ctx, input) => {
    const pending = requirePending(ctx.session, ctx.now())
    assertOffered(pending, 'passkey')
    try {
      if (pending.kind === 'login') {
        const credentials = { mfaToken: pending.token, response: input.response }
        const { body } = await ctx.runtime.upstream.request({
          method: 'POST',
          path: `${V1}/auth/mfa/passkey/verify`,
          body: input.rememberDevice === undefined ? credentials : { ...credentials, rememberDevice: input.rememberDevice },
          clientIp: ctx.clientIp, userAgent: ctx.userAgent, edge: ctx.edge,
          deviceId: ctx.deviceId()
        }, { trusted: true })
        return { status: 'authenticated', me: await openSession(ctx, body as TokenPair) }
      }
      const granted = await ctx.api<{ stepUpToken: string, expiresInSeconds: number }>({ method: 'POST', path: `${V1}/auth/step-up/passkey/verify`, body: { mfaToken: pending.token, response: input.response } })
      const context = pending.context as StepUpContext
      await ctx.session.update({
        mfa: undefined,
        su: { ...ctx.session.data.su, [context]: { token: granted.stepUpToken, exp: ctx.now() + Math.max(granted.expiresInSeconds - 5, 1) * 1000 } }
      })
      return { status: 'stepped_up', context }
    } catch (error) {
      await dropPendingWhenDead(ctx.session, error)
      throw error
    }
  },
  'auth.approveStart': async (ctx) => {
    const pending = requirePending(ctx.session, ctx.now())
    assertOffered(pending, 'approve')
    const body = { mfaToken: pending.token }
    try {
      return pending.kind === 'login'
        ? await ctx.pub<ApprovalStarted>({ method: 'POST', path: `${V1}/auth/mfa/approve/start`, body, device: true })
        : await ctx.api<ApprovalStarted>({ method: 'POST', path: `${V1}/auth/step-up/approve/start`, body: pending.action ? { ...body, action: pending.action } : body })
    } catch (error) {
      await dropPendingWhenDead(ctx.session, error)
      throw error
    }
  },
  'auth.approveStatus': async (ctx, input) => {
    const pending = requirePending(ctx.session, ctx.now())
    assertOffered(pending, 'approve')
    try {
      if (pending.kind === 'login') {
        const { body } = await ctx.runtime.upstream.request({
          method: 'POST',
          path: `${V1}/auth/mfa/approve/status`,
          body: input.rememberDevice === undefined ? { mfaToken: pending.token } : { mfaToken: pending.token, rememberDevice: input.rememberDevice },
          clientIp: ctx.clientIp, userAgent: ctx.userAgent, edge: ctx.edge,
          deviceId: ctx.deviceId()
        }, { trusted: true })
        const result = body as { status?: unknown, tokens?: TokenPair }
        if (result.status === 'approved' && result.tokens) return { status: 'authenticated', me: await openSession(ctx, result.tokens) }
        return approvalProgress(result)
      }
      const result = await ctx.api<{ status?: unknown, number?: unknown, expiresInSeconds?: unknown, stepUpToken?: string, stepUpExpiresInSeconds?: number }>({
        method: 'POST', path: `${V1}/auth/step-up/approve/status`, body: { mfaToken: pending.token }
      })
      if (result.status === 'approved' && typeof result.stepUpToken === 'string') {
        const context = pending.context as StepUpContext
        await ctx.session.update({
          mfa: undefined,
          su: { ...ctx.session.data.su, [context]: { token: result.stepUpToken, exp: ctx.now() + Math.max((result.stepUpExpiresInSeconds ?? 300) - 5, 1) * 1000 } }
        })
        return { status: 'stepped_up', context }
      }
      return approvalProgress(result)
    } catch (error) {
      await dropPendingWhenDead(ctx.session, error)
      throw error
    }
  },
  'approvals.pending': ctx => ctx.api({ method: 'GET', path: `${V1}/auth/approvals/pending` }),
  'approvals.approve': (ctx, input) => ctx.api({ method: 'POST', path: `${V1}/auth/approvals/${input.id}/approve`, body: { number: input.number } }),
  'approvals.deny': (ctx, input) => ctx.api({ method: 'POST', path: `${V1}/auth/approvals/${input.id}/deny` }),
  'approvals.block': (ctx, input) => ctx.api({ method: 'POST', path: `${V1}/auth/approvals/${input.id}/block` }),
  'auth.recoveryRequest': async (ctx, input) => {
    throttle(ctx, 'recovery')
    const pending = requirePending(ctx.session, ctx.now(), 'login')
    await ctx.human(input.turnstileToken, 'recovery')
    try {
      const accepted = await ctx.pub<{ message: string }>({ method: 'POST', path: `${V1}/auth/recovery/request`, body: { mfaToken: pending.token, reason: input.reason } })
      await ctx.session.update({ mfa: undefined })
      return accepted
    } catch (error) {
      await dropPendingWhenDead(ctx.session, error)
      throw error
    }
  },
  'auth.stepUpStart': async (ctx, input) => {
    // Only a key from the list goes on: the other device never shows text that came from the browser.
    const action = parseStepUpAction(input.action)
    const body = await ctx.api<{ stepUpToken?: string | null }>({ method: 'POST', path: `${V1}/auth/step-up/start`, body: { context: input.context, ...(action ? { action } : {}) } })
    if (typeof body.stepUpToken === 'string') {
      await ctx.session.update({ su: { ...ctx.session.data.su, [input.context]: { token: body.stepUpToken, exp: ctx.now() + 295_000 } } })
      return { required: false }
    }
    const pending = pendingFromBody(body, 'step_up', input.context, ctx.now(), action)
    if (pending) {
      await ctx.session.update({ mfa: pending })
      return { required: true, context: input.context, methods: pending.methods }
    }
    if (body.stepUpToken === null) return { required: false }
    throw new RpcFailure(502, 'The API returned an unexpected verification answer.', { errorCode: 'upstream_invalid' })
  },
  'auth.emailStart': (ctx, input) => ctx.api({ method: 'POST', path: `${V1}/auth/email/change`, body: input, stepUp: 'sensitive' }),
  'auth.emailVerify': (ctx, input) => ctx.api({ method: 'POST', path: `${V1}/auth/email/change/verify`, body: input }),
  'auth.phoneStart': (ctx, input) => ctx.api({ method: 'POST', path: `${V1}/auth/phone`, body: input, stepUp: 'sensitive' }),
  'auth.phoneVerify': (ctx, input) => ctx.api({ method: 'POST', path: `${V1}/auth/phone/verify`, body: input }),
  'auth.securitySettings': ctx => ctx.api({ method: 'GET', path: `${V1}/auth/security-settings` }),
  'auth.securitySettingsUpdate': (ctx, input) => ctx.api({ method: 'PUT', path: `${V1}/auth/security-settings`, body: input }),
  'auth.inappEnable': ctx => ctx.api({ method: 'PUT', path: `${V1}/auth/in-app-authenticator`, body: { enabled: true }, stepUp: 'sensitive' }),
  'auth.inappDisable': ctx => ctx.api({ method: 'PUT', path: `${V1}/auth/in-app-authenticator`, body: { enabled: false } }),
  'auth.inappCode': ctx => ctx.api({ method: 'GET', path: `${V1}/auth/in-app-authenticator/code` }),
  'auth.devices': ctx => ctx.api({ method: 'GET', path: `${V1}/auth/devices` }),
  'auth.deviceRevoke': (ctx, input) => discard(ctx.api({ method: 'DELETE', path: `${V1}/auth/devices/${input.id}` })),
  'auth.deviceRename': (ctx, input) => ctx.api({ method: 'PATCH', path: `${V1}/auth/devices/${input.id}`, body: { name: input.name } }),
  'auth.deviceUntrust': (ctx, input) => discard(ctx.api({ method: 'DELETE', path: `${V1}/auth/devices/${input.id}/trust` })),
  'auth.deviceBlock': (ctx, input) => discard(ctx.api({ method: 'POST', path: `${V1}/auth/devices/${input.id}/block` })),
  'auth.deviceUnblock': (ctx, input) => discard(ctx.api({ method: 'DELETE', path: `${V1}/auth/devices/${input.id}/block`, stepUp: 'sensitive' })),
  'sessions.list': (ctx, input) => ctx.api({ method: 'GET', path: `${V1}/auth/sessions`, query: input }),
  'sessions.heartbeat': async (ctx, input) => {
    // Never refreshes the login, never clears the session and never fails: a heartbeat only reports that this
    // browser is here. When the access token has run out the next real request refreshes it (or signs the person
    // out) as usual, so a heartbeat cannot keep an expired login alive.
    const { at, rt, exp } = ctx.session.data
    if (!at || !rt || (exp ?? 0) - ctx.now() < HEARTBEAT_MIN_TOKEN_LIFE_MS) return { recorded: false }
    try {
      await ctx.runtime.upstream.request({ method: 'POST', path: `${V1}/auth/sessions/heartbeat`, body: { active: input.active }, bearer: at, clientIp: ctx.clientIp, userAgent: ctx.userAgent, edge: ctx.edge })
      return { recorded: true }
    } catch {
      return { recorded: false }
    }
  },
  'sessions.revoke': (ctx, input) => discard(ctx.api({ method: 'DELETE', path: `${V1}/auth/sessions/${input.id}`, stepUp: 'sensitive' })),
  'sessions.revokeOthers': ctx => ctx.api({ method: 'POST', path: `${V1}/auth/sessions/revoke-others`, stepUp: 'sensitive' }),

  'status.get': ctx => ctx.pub({ method: 'GET', path: `${V1}/status` }),
  'settings.get': ctx => ctx.api({ method: 'GET', path: `${V1}/settings` }),
  'settings.update': (ctx, input) => ctx.api({ method: 'PUT', path: `${V1}/settings`, body: input }),
  'settings.updateRetention': (ctx, input) => ctx.api({ method: 'PUT', path: `${V1}/settings/retention`, body: input, stepUp: 'sensitive' }),

  'notifications.list': (ctx, input) => ctx.api({ method: 'GET', path: `${V1}/notifications`, query: input }),
  'notifications.counts': ctx => ctx.api({ method: 'GET', path: `${V1}/notifications/counts` }),
  'notifications.get': (ctx, input) => ctx.api({ method: 'GET', path: `${V1}/notifications/${input.id}` }),
  'notifications.patch': (ctx, input) => ctx.api({ method: 'PATCH', path: `${V1}/notifications/${input.id}`, body: omit(input, 'id') }),
  'notifications.remove': (ctx, input) => ctx.api({ method: 'DELETE', path: `${V1}/notifications/${input.id}` }),
  'notifications.bulk': (ctx, input) => ctx.api({ method: 'POST', path: `${V1}/notifications/bulk`, body: input }),
  'notifications.readAll': (ctx, input) => ctx.api({ method: 'POST', path: `${V1}/notifications/read-all`, body: input }),
  'notifications.archiveRead': ctx => ctx.api({ method: 'POST', path: `${V1}/notifications/archive-read` }),

  'users.list': (ctx, input) => ctx.api({ method: 'GET', path: `${V1}/users`, query: input }),
  'users.assignableRoles': ctx => ctx.api({ method: 'GET', path: `${V1}/users/assignable-roles` }),
  'users.get': (ctx, input) => ctx.api({ method: 'GET', path: `${V1}/users/${input.id}` }),
  'users.create': (ctx, input) => ctx.api({ method: 'POST', path: `${V1}/users`, body: input }),
  'users.update': (ctx, input) => ctx.api({ method: 'PATCH', path: `${V1}/users/${input.id}`, body: omit(input, 'id') }),
  'users.setStatus': (ctx, input) => ctx.api({ method: 'PATCH', path: `${V1}/users/${input.id}/status`, body: { status: input.status } }),
  'users.unlock': (ctx, input) => ctx.api({ method: 'POST', path: `${V1}/users/${input.id}/unlock` }),
  'users.revokeSessions': (ctx, input) => discard(ctx.api({ method: 'DELETE', path: `${V1}/users/${input.id}/sessions` })),
  'users.sessions': (ctx, input) => ctx.api({ method: 'GET', path: `${V1}/users/${input.id}/sessions`, query: omit(input, 'id') }),
  'users.revokeSession': (ctx, input) => discard(ctx.api({ method: 'DELETE', path: `${V1}/users/${input.id}/sessions/${input.sid}`, stepUp: 'sensitive' })),
  'users.setRoles': (ctx, input) => ctx.api({ method: 'PUT', path: `${V1}/users/${input.id}/roles`, body: { roleIds: input.roleIds } }),
  'users.resetPassword': (ctx, input) => discard(ctx.api({ method: 'POST', path: `${V1}/users/${input.id}/reset-password`, body: { newPassword: input.newPassword }, stepUp: 'sensitive' })),
  'users.delete': (ctx, input) => discard(ctx.api({ method: 'DELETE', path: `${V1}/users/${input.id}`, stepUp: 'sensitive' })),
  'users.approve': (ctx, input) => ctx.api({ method: 'POST', path: `${V1}/users/${input.id}/approve`, body: omit(input, 'id') }),
  'users.reject': (ctx, input) => discard(ctx.api({ method: 'POST', path: `${V1}/users/${input.id}/reject`, body: omit(input, 'id') })),
  'recovery.list': (ctx, input) => ctx.api({ method: 'GET', path: `${V1}/users/recovery-requests`, query: input }),
  'recovery.approve': (ctx, input) => discard(ctx.api({ method: 'POST', path: `${V1}/users/recovery-requests/${input.id}/approve`, stepUp: 'sensitive' })),
  'recovery.reject': (ctx, input) => discard(ctx.api({ method: 'POST', path: `${V1}/users/recovery-requests/${input.id}/reject` })),

  'roles.list': ctx => ctx.api({ method: 'GET', path: `${V1}/roles` }),
  'roles.get': (ctx, input) => ctx.api({ method: 'GET', path: `${V1}/roles/${input.id}` }),
  'roles.create': (ctx, input) => ctx.api({ method: 'POST', path: `${V1}/roles`, body: input }),
  'roles.update': (ctx, input) => ctx.api({ method: 'PATCH', path: `${V1}/roles/${input.id}`, body: omit(input, 'id') }),
  'roles.updateGrants': (ctx, input) => ctx.api({ method: 'PUT', path: `${V1}/roles/${input.id}/grants`, body: { grants: input.grants } }),
  'roles.delete': (ctx, input) => discard(ctx.api({ method: 'DELETE', path: `${V1}/roles/${input.id}` })),

  'ssoClients.list': ctx => ctx.api({ method: 'GET', path: `${V1}/sso/clients` }),
  'ssoClients.get': (ctx, input) => ctx.api({ method: 'GET', path: `${V1}/sso/clients/${input.id}` }),
  'ssoClients.create': (ctx, input) => ctx.api({ method: 'POST', path: `${V1}/sso/clients`, body: input, stepUp: 'sensitive' }),
  'ssoClients.update': (ctx, input) => ctx.api({ method: 'PATCH', path: `${V1}/sso/clients/${input.id}`, body: omit(input, 'id') }),
  'ssoClients.rotateSecret': (ctx, input) => ctx.api({ method: 'POST', path: `${V1}/sso/clients/${input.id}/rotate-secret`, stepUp: 'sensitive' }),
  'ssoClients.delete': (ctx, input) => discard(ctx.api({ method: 'DELETE', path: `${V1}/sso/clients/${input.id}`, stepUp: 'sensitive' })),

  'permissions.list': ctx => ctx.api({ method: 'GET', path: `${V1}/permissions` }),

  'policies.list': (ctx, input) => ctx.api({ method: 'GET', path: `${V1}/policies`, query: input }),
  'policies.get': (ctx, input) => ctx.api({ method: 'GET', path: `${V1}/policies/${input.id}` }),
  'policies.create': (ctx, input) => ctx.api({ method: 'POST', path: `${V1}/policies`, body: input }),
  'policies.update': (ctx, input) => ctx.api({ method: 'PATCH', path: `${V1}/policies/${input.id}`, body: omit(input, 'id') }),
  'policies.delete': (ctx, input) => discard(ctx.api({ method: 'DELETE', path: `${V1}/policies/${input.id}` })),
  'policies.attributes': ctx => ctx.api({ method: 'GET', path: `${V1}/policies/attributes` }),
  'policies.simulate': (ctx, input) => ctx.api({ method: 'POST', path: `${V1}/policies/simulate`, body: input }),

  'auditTrail.list': (ctx, input) => ctx.api({ method: 'GET', path: `${V1}/audit-trail`, query: input }),
  'auditTrail.get': (ctx, input) => ctx.api({ method: 'GET', path: `${V1}/audit-trail/${input.id}` }),
  'auditTrail.changes': (ctx, input) => ctx.api({ method: 'GET', path: `${V1}/audit-trail/changes`, query: input }),
  'auditTrail.filters': ctx => ctx.api({ method: 'GET', path: `${V1}/audit-trail/filters` }),
  'auditLogs.list': (ctx, input) => ctx.api({ method: 'GET', path: `${V1}/audit-logs`, query: input }),
  'auditLogs.get': (ctx, input) => ctx.api({ method: 'GET', path: `${V1}/audit-logs/${input.id}` }),
  'auditLogs.summary': (ctx, input) => ctx.api({ method: 'GET', path: `${V1}/audit-logs/summary`, query: input }),
  'auditLogs.retention': ctx => ctx.api({ method: 'GET', path: `${V1}/audit-logs/retention` }),

  ...systemHandlers
}
