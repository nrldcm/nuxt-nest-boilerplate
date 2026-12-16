import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { opAccess, opSchemas, publicOps, type OpName } from '../../shared/rpc/contract'
import type { OpContext } from '../../server/rpc/context'
import { handlers } from '../../server/rpc/registry'
import { RpcFailure } from '../../server/utils/errors'
import { assertUpstreamPath } from '../../server/utils/upstream'
import { makeContext, type RecordedCall } from './helpers/op-context'
import { SYSTEM_SAMPLES } from './helpers/system-console'

const id = '0b1c2d3e-0000-4000-8000-000000000000'
const pw = 'Sup3r-Secret-Passw0rd!'
const sid = 'Ab3_-xYz9QwErTyU'

const samples: Record<OpName, unknown> = {
  'auth.login': { email: 'a@b.co', password: pw },
  'auth.logout': {},
  'auth.me': {},
  'auth.logoutAll': {},
  'auth.changePassword': { currentPassword: pw, newPassword: `${pw}2` },
  'auth.mfaStatus': {},
  'auth.mfaEnroll': {},
  'auth.mfaConfirm': { code: '123456' },
  'auth.mfaRecoveryCodes': {},
  'auth.mfaDisable': {},
  'auth.signup': { email: 'a@b.co', password: pw, firstName: 'A', lastName: 'B', phone: '+639171234567' },
  'auth.verifyEmail': { token: 'A'.repeat(43) },
  'auth.resendVerification': {},
  'auth.forgotPassword': { email: 'a@b.co' },
  'auth.resetPassword': { token: 'A'.repeat(43), newPassword: pw },
  'auth.oauthProviders': {},
  'auth.oauthStart': { provider: 'google', intent: 'login', redirect: '/users' },
  'auth.identities': {},
  'auth.identityUnlink': { id },
  'auth.mfaPending': {},
  'auth.mfaCancel': {},
  'auth.mfaChallenge': { method: 'sms' },
  'auth.mfaVerify': { method: 'totp', code: '123456' },
  'passkeys.list': {},
  'passkeys.registerOptions': {},
  'passkeys.registerVerify': { name: 'Laptop', response: { id: 'abc', rawId: 'abc', type: 'public-key', response: { clientDataJSON: 'x' } } },
  'passkeys.rename': { id, name: 'Phone' },
  'passkeys.remove': { id },
  'auth.passkeyOptions': {},
  'auth.passkeyLogin': { response: { id: 'abc', rawId: 'abc', type: 'public-key', response: {} } },
  'auth.mfaPasskeyOptions': {},
  'auth.mfaPasskeyVerify': { response: { id: 'abc', rawId: 'abc', type: 'public-key', response: {} }, rememberDevice: true },
  'auth.approveStart': {},
  'auth.approveStatus': { rememberDevice: true },
  'approvals.pending': {},
  'approvals.approve': { id, number: 47 },
  'approvals.deny': { id },
  'approvals.block': { id },
  'auth.recoveryRequest': { reason: 'I lost my phone and backup codes' },
  'auth.stepUpStart': { context: 'sensitive' },
  'auth.emailStart': { email: 'new@b.co' },
  'auth.emailVerify': { email: 'new@b.co', code: '123456' },
  'auth.phoneStart': { phone: '+639171234567' },
  'auth.phoneVerify': { code: '123456' },
  'auth.securitySettings': {},
  'auth.securitySettingsUpdate': { preferences: { login: ['totp', 'email'] }, newDeviceAlerts: false },
  'auth.inappEnable': {},
  'auth.inappDisable': {},
  'auth.inappCode': {},
  'auth.devices': {},
  'auth.deviceRevoke': { id },
  'auth.deviceUntrust': { id },
  'auth.deviceBlock': { id },
  'auth.deviceUnblock': { id },
  'auth.deviceRename': { id, name: 'Work laptop' },
  'sessions.list': { include: 'ended', cursor: 'abc.def', limit: 20 },
  'sessions.heartbeat': { active: true },
  'sessions.revoke': { id: sid },
  'sessions.revokeOthers': {},
  'status.get': {},
  'settings.get': {},
  'settings.update': { features: { 'auth.signup': { enabled: false, message: 'Back soon' } }, maintenance: { enabled: true } },
  'settings.updateRetention': { auditTrailDays: 365, auditLogsDays: 0 },
  'notifications.list': { box: 'inbox', unread: true, category: 'security', severity: 'critical', cursor: 'abc.def', limit: 20 },
  'notifications.counts': {},
  'notifications.get': { id },
  'notifications.patch': { id, read: true },
  'notifications.remove': { id },
  'notifications.bulk': { ids: [id], action: 'archive' },
  'notifications.readAll': { category: 'system' },
  'notifications.archiveRead': {},
  'users.list': { page: 1, limit: 10, search: 'x', status: 'active', sort: 'email', order: 'asc' },
  'users.get': { id },
  'users.assignableRoles': {},
  'users.create': { email: 'a@b.co', password: pw, firstName: 'A', lastName: 'B' },
  'users.update': { id, firstName: 'Z' },
  'users.setStatus': { id, status: 'suspended' },
  'users.unlock': { id },
  'users.revokeSessions': { id },
  'users.sessions': { id, include: 'ended', limit: 10 },
  'users.revokeSession': { id, sid },
  'users.setRoles': { id, roleIds: [id] },
  'users.resetPassword': { id, newPassword: pw },
  'users.delete': { id },
  'users.approve': { id, roleIds: [id], department: 'engineering' },
  'users.reject': { id, reason: 'Not a customer' },
  'recovery.list': { status: 'open', page: 1 },
  'recovery.approve': { id },
  'recovery.reject': { id },
  'roles.list': {},
  'roles.get': { id },
  'roles.create': { name: 'editor', level: 10 },
  'roles.update': { id, level: 20 },
  'roles.updateGrants': { id, grants: [{ permission: 'users:read' }] },
  'roles.delete': { id },
  'ssoClients.list': {},
  'ssoClients.get': { id },
  'ssoClients.create': { name: 'Shop', type: 'confidential', redirectUris: ['https://shop.example.com/callback'], allowedScopes: ['openid', 'email'] },
  'ssoClients.update': { id, enabled: false },
  'ssoClients.rotateSecret': { id },
  'ssoClients.delete': { id },
  'permissions.list': {},
  'policies.list': { enabled: true },
  'policies.get': { id },
  'policies.create': { name: 'p1', effect: 'deny', actions: ['users:delete'] },
  'policies.update': { id, enabled: false },
  'policies.delete': { id },
  'policies.attributes': {},
  'policies.simulate': { userId: id, action: 'users:read' },
  'auditTrail.list': { limit: 5 },
  'auditTrail.get': { id },
  'auditTrail.changes': { person: 'maria', type: 'users', action: 'users:update', outcome: 'success', from: '2026-12-01T00:00:00Z', limit: 20 },
  'auditTrail.filters': {},
  'auditLogs.list': { statusClass: '5xx' },
  'auditLogs.get': { id },
  'auditLogs.summary': {},
  'auditLogs.retention': {},
  ...SYSTEM_SAMPLES
}

const schemaText = readFileSync(new URL('../../shared/api/schema.d.ts', import.meta.url), 'utf8')
const documented = new Map<string, Set<string>>()
for (const match of schemaText.matchAll(/^ {4}"(\/api\/v1\/[^"]+)": \{([\s\S]*?)^ {4}\};/gm)) {
  const methods = new Set([...match[2]!.matchAll(/^ {8}(get|put|post|delete|patch): operations/gm)].map(m => m[1]!.toUpperCase()))
  documented.set(match[1]!, methods)
}

function isDocumented(method: string, path: string): boolean {
  for (const [template, methods] of documented) {
    const pattern = new RegExp(`^${template.replace(/\{[^}]+\}/g, '[^/]+')}$`)
    if (pattern.test(path) && methods.has(method)) return true
  }
  return false
}

/** Regenerate shared/api/schema.d.ts with `npm run api:types` against the new API, then empty this list. */
const NOT_YET_IN_API_DOCUMENT = new Set<string>()

function normalized(call: RecordedCall): string {
  return `${call.method} ${call.path.replace(/\/[0-9a-f]{8}-[0-9a-f-]{27}/g, '/:id')}`
}

describe('operation registry', () => {
  it('has a handler and a schema for exactly the same operations', () => {
    expect(Object.keys(handlers).sort()).toEqual(Object.keys(opSchemas).sort())
    expect(Object.keys(samples).sort()).toEqual(Object.keys(opSchemas).sort())
  })

  it.each(Object.keys(opSchemas) as OpName[])('%s only reaches allow-listed business endpoints', async (name) => {
    const parsed = opSchemas[name].parse(samples[name])
    const { ctx, calls } = makeContext()
    await (handlers[name] as (ctx: OpContext, input: unknown) => Promise<unknown>)(ctx, parsed)

    if (name !== 'auth.logout' && name !== 'auth.mfaPending' && name !== 'auth.mfaCancel') expect(calls.length).toBeGreaterThan(0)
    for (const call of calls) {
      expect(() => assertUpstreamPath(call.path, call.via === 'trusted'), call.path).not.toThrow()
      if (call.via !== 'trusted') expect(() => assertUpstreamPath(call.path)).not.toThrow()
      expect(call.path.startsWith('/api/v1/')).toBe(true)
      if (NOT_YET_IN_API_DOCUMENT.has(normalized(call))) continue
      expect(isDocumented(call.method, call.path), `${call.method} ${call.path} is not in the API's OpenAPI document`).toBe(true)
    }
  })

  it('lists no endpoint as pending once the API documents it', () => {
    for (const key of NOT_YET_IN_API_DOCUMENT) {
      const [method, path] = key.split(' ') as [string, string]
      expect(isDocumented(method, path.replace(':id', id)), `${key} is documented now: remove it from NOT_YET_IN_API_DOCUMENT`).toBe(false)
    }
  })

  it('declares an access rule for every operation, and only public ones skip the session', () => {
    expect(Object.keys(opAccess).sort()).toEqual(Object.keys(opSchemas).sort())
    expect(publicOps.every(name => opAccess[name] === 'public')).toBe(true)
    for (const name of ['settings.get', 'settings.update', 'users.approve', 'recovery.approve', 'recovery.list'] as OpName[]) {
      expect(opAccess[name]).toMatch(/^[a-z-]+:[a-z-]+$/)
    }
  })

  it('never forwards the path id inside the body or an unvalidated segment', async () => {
    const { ctx, calls } = makeContext()
    await handlers['users.update'](ctx, opSchemas['users.update'].parse({ id: id.toUpperCase(), firstName: 'Z' }))
    expect(calls[0]!.path).toBe(`/api/v1/users/${id}`)
    expect(calls[0]!.body).toEqual({ firstName: 'Z' })
  })

  it('asks for step-up before an SSO app secret is shown or an app removed', async () => {
    for (const name of ['ssoClients.create', 'ssoClients.rotateSecret', 'ssoClients.delete'] as const) {
      const { ctx, calls } = makeContext()
      await (handlers[name] as (ctx: OpContext, input: unknown) => Promise<unknown>)(ctx, opSchemas[name].parse(samples[name]))
      expect(calls[0]!.stepUp, name).toBe('sensitive')
    }
    const { ctx, calls } = makeContext()
    await handlers['ssoClients.update'](ctx, opSchemas['ssoClients.update'].parse({ id, name: 'Shop 2' }))
    expect(calls[0]!.body).toEqual({ name: 'Shop 2' })
  })

  describe('audit trail and retention', () => {
    it('reads the readable trail, its filters and the request log retention from the audit endpoints', async () => {
      const { ctx, calls } = makeContext()
      await handlers['auditTrail.changes'](ctx, opSchemas['auditTrail.changes'].parse({ personId: id.toUpperCase(), type: 'roles', page: 2 }))
      await handlers['auditTrail.filters'](ctx, {})
      await handlers['auditLogs.retention'](ctx, {})
      expect(calls.map(c => `${c.method} ${c.path}`)).toEqual([
        'GET /api/v1/audit-trail/changes',
        'GET /api/v1/audit-trail/filters',
        'GET /api/v1/audit-logs/retention'
      ])
      expect(calls[0]!.query).toEqual({ personId: id, type: 'roles', page: 2 })
    })

    it('needs the audit permissions to read, and settings:update to change retention', () => {
      expect(opAccess['auditTrail.changes']).toBe('audit-trail:read')
      expect(opAccess['auditTrail.filters']).toBe('audit-trail:read')
      expect(opAccess['auditLogs.retention']).toBe('audit-logs:read')
      expect(opAccess['settings.updateRetention']).toBe('settings:update')
    })

    it('asks for step-up before retention changes, and sends only what was set', async () => {
      const { ctx, calls } = makeContext()
      await handlers['settings.updateRetention'](ctx, opSchemas['settings.updateRetention'].parse({ auditLogsDays: 180 }))
      expect(calls[0]).toMatchObject({ method: 'PUT', path: '/api/v1/settings/retention', stepUp: 'sensitive', body: { auditLogsDays: 180 } })
    })

    it('keeps retention to 0 (forever) or 90 to 3650 whole days, and refuses an empty change', () => {
      const schema = opSchemas['settings.updateRetention']
      for (const days of [0, 90, 365, 3650]) expect(schema.safeParse({ auditTrailDays: days }).success, String(days)).toBe(true)
      for (const days of [1, 30, 89, 3651, -1, 90.5]) expect(schema.safeParse({ auditTrailDays: days }).success, String(days)).toBe(false)
      expect(schema.safeParse({}).success).toBe(false)
      expect(schema.safeParse({ auditTrailDays: 365, other: 1 }).success).toBe(false)
    })

    it('does not let the general settings update carry retention', () => {
      expect(opSchemas['settings.update'].safeParse({ retention: { auditTrailDays: 365 } }).success).toBe(false)
    })
  })

  it('requires openid among the scopes of an SSO app', () => {
    expect(opSchemas['ssoClients.create'].safeParse({ name: 'Shop', type: 'public', redirectUris: ['https://a.example/cb'], allowedScopes: ['email'] }).success).toBe(false)
    expect(opSchemas['ssoClients.create'].safeParse({ name: 'Shop', type: 'public', redirectUris: [], allowedScopes: ['openid'] }).success).toBe(false)
  })

  describe('sessions', () => {
    it('asks for step-up when ending sessions, and forwards the right paths', async () => {
      const cases = [
        ['sessions.revoke', { id: sid }, 'DELETE', `/api/v1/auth/sessions/${sid}`],
        ['sessions.revokeOthers', {}, 'POST', '/api/v1/auth/sessions/revoke-others'],
        ['users.revokeSession', { id, sid }, 'DELETE', `/api/v1/users/${id}/sessions/${sid}`]
      ] as const
      for (const [name, input, method, path] of cases) {
        const { ctx, calls } = makeContext()
        await (handlers[name] as (ctx: OpContext, input: unknown) => Promise<unknown>)(ctx, opSchemas[name].parse(input))
        expect(calls).toHaveLength(1)
        expect(calls[0]).toMatchObject({ method, path, stepUp: 'sensitive', via: 'api' })
        expect(() => assertUpstreamPath(path)).not.toThrow()
      }
    })

    it('lists with only the paging fields and keeps the user id in the path', async () => {
      const own = makeContext()
      await handlers['sessions.list'](own.ctx, opSchemas['sessions.list'].parse({ include: 'ended', limit: 5 }))
      expect(own.calls[0]).toMatchObject({ method: 'GET', path: '/api/v1/auth/sessions', query: { include: 'ended', limit: 5 } })
      const other = makeContext()
      await handlers['users.sessions'](other.ctx, opSchemas['users.sessions'].parse({ id: id.toUpperCase(), cursor: 'c.d' }))
      expect(other.calls[0]).toMatchObject({ method: 'GET', path: `/api/v1/users/${id}/sessions`, query: { cursor: 'c.d' } })
      expect(other.calls[0]!.stepUp).toBeUndefined()
    })

    it('renames a device, or goes back to the automatic name with null', async () => {
      const named = makeContext()
      await handlers['auth.deviceRename'](named.ctx, opSchemas['auth.deviceRename'].parse({ id, name: '  Work laptop  ' }))
      expect(named.calls[0]).toMatchObject({ method: 'PATCH', path: `/api/v1/auth/devices/${id}`, body: { name: 'Work laptop' } })
      const reset = makeContext()
      await handlers['auth.deviceRename'](reset.ctx, opSchemas['auth.deviceRename'].parse({ id, name: null }))
      expect(reset.calls[0]!.body).toEqual({ name: null })
    })

    it('rejects bad session ids, paging and device names before a handler runs', () => {
      for (const bad of ['../x', 'short', `${sid}/x`, `${sid}?a=1`, 'a'.repeat(37), '', 'ab cd efgh']) {
        expect(opSchemas['sessions.revoke'].safeParse({ id: bad }).success, bad).toBe(false)
        expect(opSchemas['users.revokeSession'].safeParse({ id, sid: bad }).success, bad).toBe(false)
      }
      expect(opSchemas['sessions.list'].safeParse({ limit: 0 }).success).toBe(false)
      expect(opSchemas['sessions.list'].safeParse({ limit: 51 }).success).toBe(false)
      expect(opSchemas['sessions.list'].safeParse({ include: 'all' }).success).toBe(false)
      expect(opSchemas['sessions.list'].safeParse({ userId: id }).success).toBe(false)
      expect(opSchemas['sessions.heartbeat'].safeParse({ active: 'yes' }).success).toBe(false)
      expect(opSchemas['sessions.heartbeat'].safeParse({}).success).toBe(false)
      for (const name of ['', '   ', 'a'.repeat(61), 'bad\u0007name']) {
        expect(opSchemas['auth.deviceRename'].safeParse({ id, name }).success, JSON.stringify(name)).toBe(false)
      }
      expect(opSchemas['auth.deviceRename'].safeParse({ id }).success).toBe(false)
    })

    it('guards the admin operations with the permissions of the API', () => {
      expect(opAccess['users.sessions']).toBe('users:read')
      expect(opAccess['users.revokeSession']).toBe('users:revoke-sessions')
      for (const name of ['sessions.list', 'sessions.heartbeat', 'sessions.revoke', 'sessions.revokeOthers', 'auth.deviceRename'] as OpName[]) {
        expect(opAccess[name]).toBe('session')
      }
    })

    it('sends a heartbeat with the access token the browser never sees, and returns nothing but a flag', async () => {
      const { ctx, calls } = makeContext({ respond: () => ({ at: 'leaked', rt: 'leaked' }) })
      const result = await handlers['sessions.heartbeat'](ctx, { active: false })
      expect(result).toEqual({ recorded: true })
      expect(calls).toHaveLength(1)
      expect(calls[0]).toMatchObject({ method: 'POST', path: '/api/v1/auth/sessions/heartbeat', body: { active: false }, bearer: 'at' })
    })

    it('does not send, refresh or clear anything when the access token has run out', async () => {
      const { ctx, calls, state } = makeContext({ session: { at: 'at', rt: 'rt', exp: 1_000 + 5_000 }, now: 1_000 })
      expect(await handlers['sessions.heartbeat'](ctx, { active: true })).toEqual({ recorded: false })
      expect(calls).toHaveLength(0)
      expect(state.cleared).toBe(0)
      const signedOut = makeContext({ session: { at: undefined, rt: undefined } })
      expect(await handlers['sessions.heartbeat'](signedOut.ctx, { active: true })).toEqual({ recorded: false })
      expect(signedOut.calls).toHaveLength(0)
    })

    it('never fails and never signs out when the API refuses the heartbeat', async () => {
      const { ctx, state } = makeContext({
        respond: () => {
          throw new RpcFailure(401, 'Your session was ended.', { errorCode: 'session_terminated' })
        }
      })
      expect(await handlers['sessions.heartbeat'](ctx, { active: true })).toEqual({ recorded: false })
      expect(state.cleared).toBe(0)
      expect(state.data.at).toBe('at')
    })
  })

  it('rejects a path traversal attempt in an id before a handler runs', () => {
    expect(opSchemas['users.get'].safeParse({ id: '../../metrics' }).success).toBe(false)
    expect(opSchemas['users.get'].safeParse({ id: `${id}/../../x` }).success).toBe(false)
  })
})
