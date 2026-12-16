import { describe, expect, it } from 'vitest'
import { KeyRing } from '../../shared/crypto/jwe'
import { opAccess, opSchemas, type OpName } from '../../shared/rpc/contract'
import type { ConfigItem, ConfigVersion, ServiceInstance } from '../../shared/types/system-console'
import type { OpContext } from '../../server/rpc/context'
import { handlers } from '../../server/rpc/registry'
import { createUpstream } from '../../server/utils/upstream'
import { RpcFailure } from '../../server/utils/errors'
import { consoleAvailability } from '../../app/utils/system-console'
import {
  buildChangeRequest, buildReview, canDecide, canRestore, changeText, dropSecrets, filterItems, groupCounts, NO_FILTERS, pruneDraft, readOnlyReason, reasonIssue,
  riskNote, secretText, valueIssue, valueText, violationErrors, withDraftValue, withoutDraftValue, type ConfigDraft
} from '../../app/utils/system-config'
import { formatUptime, restartImpact, restartOffReason, viewInstances } from '../../app/utils/system-instances'
import {
  RESTART_STALL_MS, currentView, isSettled, observeRestart, restartMessage, startRestart
} from '../../app/utils/system-restart'
import { RpcError } from '../../app/utils/rpc-error'
import { createFakeApi } from './helpers/fake-api'
import { makeContext } from './helpers/op-context'
import { SYSTEM_SAMPLES } from './helpers/system-console'

const id = '0b1c2d3e-0000-4000-8000-000000000000'
const SYSTEM_OPS = Object.keys(SYSTEM_SAMPLES) as (keyof typeof SYSTEM_SAMPLES)[]

type AnyHandler = (ctx: OpContext, input: unknown) => Promise<unknown>
async function run(name: OpName, input: unknown, respond?: (call: { path: string }) => unknown) {
  const { ctx, calls } = makeContext(respond ? { respond: respond as never } : {})
  const result = await (handlers[name] as AnyHandler)(ctx, opSchemas[name].parse(input))
  return { calls, result }
}

function item(overrides: Partial<ConfigItem> = {}): ConfigItem {
  return {
    key: 'DB_POOL_SIZE', service: 'api', group: 'Database pool', type: 'int', reload: 'restart', description: 'A setting', bootstrap: false,
    values: null, source: 'default', value: '10', isSet: true, overrideVersion: null, restartRequired: false, ...overrides
  }
}

const ITEMS: ConfigItem[] = [
  item({ description: 'Database connections per instance' }),
  item({ key: 'LOG_JSON', group: 'Observability', type: 'bool', reload: 'hot', description: 'Writes logs as JSON', value: 'false' }),
  item({ key: 'EMAIL_PROVIDER', group: 'Notifications', type: 'enum', values: ['resend', 'sendgrid', 'outbox'], value: 'outbox', source: 'override', overrideVersion: 3 }),
  item({ key: 'CORS_ORIGINS', group: 'Security', type: 'list', description: 'Browser origins allowed to call the API', value: 'https://a.example,https://b.example', source: 'env' }),
  item({ key: 'WEB_BASE_URL', group: 'Notifications', type: 'url', value: 'https://app.example.com', source: 'env' }),
  item({ key: 'RESEND_API_KEY', group: 'Notifications', type: 'secret', value: null, isSet: true, source: 'override', overrideVersion: 5, description: 'Resend API key' }),
  item({ key: 'OTP_PEPPER', group: 'Security', type: 'secret', value: null, isSet: false, description: 'Key for one-time codes; changing it invalidates codes already sent' }),
  item({ key: 'DB_HOST', group: 'Database pool', type: 'string', value: 'db.internal', bootstrap: true, source: 'env' }),
  item({ key: 'NOTIFICATIONS_RETRY_INTERVAL_MS', group: 'Notifications', value: '5000', restartRequired: true, source: 'override', overrideVersion: 2 })
]
const byKey = (key: string) => ITEMS.find(entry => entry.key === key)!

describe('system console operations', () => {
  it('has a schema, a handler, a sample and an access rule for every operation', () => {
    for (const name of SYSTEM_OPS) {
      expect(handlers[name], name).toBeTypeOf('function')
      expect(opSchemas[name].safeParse(SYSTEM_SAMPLES[name]).success, name).toBe(true)
      expect(opAccess[name], name).toMatch(/^system:/)
    }
  })

  it('reads need a read permission, writes need their own, restart needs restart', () => {
    expect(opAccess['system.status']).toBe('system:config:read|system:restart')
    expect(opAccess['system.instances']).toBe('system:config:read|system:restart')
    for (const name of ['system.config', 'system.versions', 'system.version', 'system.versionDiff'] as const) expect(opAccess[name]).toBe('system:config:read')
    for (const name of ['system.configChange', 'system.versionRestore', 'system.versionApprove', 'system.versionReject'] as const) expect(opAccess[name]).toBe('system:config:write')
    expect(opAccess['system.restart']).toBe('system:restart')
  })

  it('forwards each operation to the right endpoint, and asks for step-up on every write', async () => {
    const rows = [
      ['system.status', {}, 'GET', '/api/v1/system/status', undefined],
      ['system.config', { service: 'web' }, 'GET', '/api/v1/system/config', undefined],
      ['system.configChange', SYSTEM_SAMPLES['system.configChange'], 'PUT', '/api/v1/system/config', 'sensitive'],
      ['system.versions', SYSTEM_SAMPLES['system.versions'], 'GET', '/api/v1/system/config/versions', undefined],
      ['system.version', { id: id.toUpperCase() }, 'GET', `/api/v1/system/config/versions/${id}`, undefined],
      ['system.versionDiff', { id, against: 'current' }, 'GET', `/api/v1/system/config/versions/${id}/diff`, undefined],
      ['system.versionRestore', { id, reason: 'Back to good' }, 'POST', `/api/v1/system/config/versions/${id}/restore`, 'sensitive'],
      ['system.versionApprove', { id }, 'POST', `/api/v1/system/config/versions/${id}/approve`, 'sensitive'],
      ['system.versionReject', { id, reason: 'Not now' }, 'POST', `/api/v1/system/config/versions/${id}/reject`, 'sensitive'],
      ['system.instances', {}, 'GET', '/api/v1/system/instances', undefined],
      ['system.restart', { service: 'api', mode: 'rolling', reason: 'Pick up changes' }, 'POST', '/api/v1/system/restart', 'sensitive']
    ] as const
    for (const [name, input, method, path, stepUp] of rows) {
      const { calls } = await run(name, input)
      expect(calls, name).toHaveLength(1)
      expect(calls[0], name).toMatchObject({ method, path, via: 'api' })
      expect(calls[0]!.stepUp, name).toBe(stepUp)
    }
  })

  it('sends the service, reason and changes of a change, and nothing else', async () => {
    const { calls } = await run('system.configChange', { reason: '  Raise the pool  ', changes: [{ key: 'DB_POOL_SIZE', value: '20' }, { key: 'LOG_JSON', value: null }] })
    expect(calls[0]!.body).toEqual({ service: 'api', reason: 'Raise the pool', changes: [{ key: 'DB_POOL_SIZE', value: '20' }, { key: 'LOG_JSON', value: null }] })
  })

  it('defaults the service to api and passes list filters as a query', async () => {
    expect((await run('system.config', {})).calls[0]!.query).toEqual({ service: 'api' })
    expect((await run('system.versions', { status: 'pending', limit: 5, before: 9 })).calls[0]!.query).toEqual({ service: 'api', status: 'pending', limit: 5, before: 9 })
    expect((await run('system.instances', {})).calls[0]!.query).toEqual({})
  })

  it('sends instanceId only for a single restart', async () => {
    const single = await run('system.restart', { service: 'web', mode: 'single', instanceId: id.toUpperCase(), reason: 'One only' })
    expect(single.calls[0]!.body).toEqual({ service: 'web', mode: 'single', instanceId: id, reason: 'One only' })
    const all = await run('system.restart', { service: 'web', mode: 'all', reason: 'Everything' })
    expect(all.calls[0]!.body).toEqual({ service: 'web', mode: 'all', reason: 'Everything' })
  })

  it('previews a restore against the current configuration, and restores with a reason only', async () => {
    const preview = await run('system.versionDiff', { id, against: 'current' })
    expect(preview.calls[0]).toMatchObject({ method: 'GET', query: { against: 'current' } })
    expect(preview.calls[0]!.body).toBeUndefined()
    expect((await run('system.versionDiff', { id })).calls[0]!.query).toEqual({ against: 'previous' })
    const restore = await run('system.versionRestore', { id, reason: '  Back to good  ' })
    expect(restore.calls[0]!.body).toEqual({ reason: 'Back to good' })
  })

  it('approves without a body, and rejects with a reason', async () => {
    expect((await run('system.versionApprove', { id })).calls[0]!.body).toBeUndefined()
    expect((await run('system.versionReject', { id, reason: 'Wrong value' })).calls[0]!.body).toEqual({ reason: 'Wrong value' })
  })

  describe('input limits', () => {
    const base = { reason: 'Because', changes: [{ key: 'DB_POOL_SIZE', value: '20' }] }
    const bad = (name: OpName, input: unknown) => expect(opSchemas[name].safeParse(input).success).toBe(false)

    it('requires a reason of 3 to 500 characters for every write', () => {
      for (const reason of ['', 'ab', '  a  ', 'x'.repeat(501)]) {
        bad('system.configChange', { ...base, reason })
        bad('system.versionRestore', { id, reason })
        bad('system.versionReject', { id, reason })
        bad('system.restart', { service: 'api', mode: 'all', reason })
      }
      expect(opSchemas['system.versionRestore'].safeParse({ id, reason: 'x'.repeat(500) }).success).toBe(true)
    })

    it('limits the changes: 1 to 50, one per setting, valid names and values', () => {
      bad('system.configChange', { ...base, changes: [] })
      bad('system.configChange', { ...base, changes: Array.from({ length: 51 }, (_, index) => ({ key: `KEY_${index}`, value: '1' })) })
      expect(opSchemas['system.configChange'].safeParse({ ...base, changes: Array.from({ length: 50 }, (_, index) => ({ key: `KEY_${index}`, value: '1' })) }).success).toBe(true)
      bad('system.configChange', { ...base, changes: [{ key: 'A', value: '1' }, { key: 'A', value: '2' }] })
      bad('system.configChange', { ...base, changes: [{ key: '../x', value: '1' }] })
      bad('system.configChange', { ...base, changes: [{ key: '', value: '1' }] })
      bad('system.configChange', { ...base, changes: [{ key: 'A', value: 'x'.repeat(4097) }] })
      bad('system.configChange', { ...base, changes: [{ key: 'A', value: 'line\nbreak' }] })
      bad('system.configChange', { ...base, changes: [{ key: 'A' }] })
      bad('system.configChange', { ...base, changes: [{ key: 'A', value: 1 }] })
      bad('system.configChange', { ...base, extra: true })
      bad('system.configChange', { ...base, service: 'db' })
    })

    it('needs instanceId for a single restart and refuses it otherwise', () => {
      bad('system.restart', { service: 'api', mode: 'single', reason: 'Because' })
      bad('system.restart', { service: 'api', mode: 'rolling', instanceId: id, reason: 'Because' })
      bad('system.restart', { service: 'api', mode: 'later', reason: 'Because' })
      bad('system.restart', { mode: 'all', reason: 'Because' })
      bad('system.restart', { service: 'api', mode: 'single', instanceId: '../x', reason: 'Because' })
    })

    it('limits history queries and rejects ids that are not UUIDs', () => {
      bad('system.versions', { limit: 0 })
      bad('system.versions', { limit: 101 })
      bad('system.versions', { before: 0 })
      bad('system.versions', { status: 'deleted' })
      bad('system.versions', { service: 'api', unknown: 1 })
      for (const name of ['system.version', 'system.versionApprove'] as const) {
        bad(name, { id: '../../metrics' })
        bad(name, { id: `${id}/../x` })
      }
      bad('system.versionDiff', { id, against: 'next' })
    })
  })

  describe('secrets', () => {
    const listWithSecret = {
      service: 'api', version: 4,
      items: [
        { ...item({ key: 'RESEND_API_KEY', type: 'secret', value: 'should-never-be-here', isSet: true }), hint: { fingerprint: 'abcd1234', last4: 'wxyz' } },
        { ...item(), hint: null }
      ]
    }

    it('drops the fingerprint, the last characters and any value of a secret before the browser sees them', async () => {
      const { result } = await run('system.config', {}, () => listWithSecret)
      const text = JSON.stringify(result)
      expect(text).not.toContain('abcd1234')
      expect(text).not.toContain('wxyz')
      expect(text).not.toContain('should-never-be-here')
      expect(text).not.toContain('hint')
      const items = (result as { items: ConfigItem[] }).items
      expect(items[0]).toMatchObject({ key: 'RESEND_API_KEY', value: null, isSet: true })
      expect(items[1]).toMatchObject({ key: 'DB_POOL_SIZE', value: '10' })
    })

    it('shows a secret in the history as "changed" only: fingerprints are dropped', async () => {
      const version: ConfigVersion = {
        id, version: 6, service: 'api', status: 'applied', reason: 'Rotate', createdBy: { id: 'u1', name: 'Ana' }, approvedBy: null,
        createdAt: '2026-12-01T10:00:00.000Z', appliedAt: '2026-12-01T10:00:00.000Z', restoredFromVersion: null,
        changes: [{ key: 'RESEND_API_KEY', secret: true, from: 'aaaa1111', to: 'bbbb2222' }, { key: 'DB_POOL_SIZE', secret: false, from: '10', to: '20' }]
      }
      for (const [name, input, shape] of [
        ['system.version', { id }, version],
        ['system.versions', {}, { items: [version], nextBefore: null }],
        ['system.versionRestore', { id, reason: 'Again' }, version],
        ['system.versionApprove', { id }, version],
        ['system.configChange', SYSTEM_SAMPLES['system.configChange'], version],
        ['system.versionDiff', { id, against: 'current' }, { id, version: 6, service: 'api', against: 'current', changes: version.changes }]
      ] as const) {
        const { result } = await run(name, input, () => shape)
        const text = JSON.stringify(result)
        expect(text, name).not.toContain('aaaa1111')
        expect(text, name).not.toContain('bbbb2222')
        expect(text, name).toContain('"from":"10"')
      }
    })

    it('shows only "Set" or "Not set" for a secret, and "Changed" in the history', () => {
      expect(secretText({ isSet: true })).toBe('Set')
      expect(secretText({ isSet: false })).toBe('Not set')
      const line = changeText({ key: 'RESEND_API_KEY', secret: true, from: 'aaaa1111', to: 'bbbb2222' })
      expect(line.summary).toBe('Changed')
      expect(JSON.stringify(line)).not.toMatch(/aaaa1111|bbbb2222/)
    })

    it('never puts a typed secret in the review, and drops it from the draft when saving starts', () => {
      const typed = 'hunter2-Sup3r-Secret-Value'
      const draft: ConfigDraft = { RESEND_API_KEY: typed, DB_POOL_SIZE: '20' }
      const review = buildReview(ITEMS, draft)
      expect(JSON.stringify(review)).not.toContain(typed)
      expect(review.find(row => row.key === 'RESEND_API_KEY')).toMatchObject({ secret: true, from: 'Set', to: 'New secret' })

      const request = buildChangeRequest('api', ITEMS, draft, 'Rotate the key')
      expect(request.changes).toContainEqual({ key: 'RESEND_API_KEY', value: typed })

      const { draft: rest, dropped } = dropSecrets(ITEMS, draft)
      expect(JSON.stringify(rest)).not.toContain(typed)
      expect(rest).toEqual({ DB_POOL_SIZE: '20' })
      expect(dropped).toEqual(['RESEND_API_KEY'])
    })

    it('keeps "remove the override" of a secret, which carries no value', () => {
      const { draft, dropped } = dropSecrets(ITEMS, { RESEND_API_KEY: null })
      expect(draft).toEqual({ RESEND_API_KEY: null })
      expect(dropped).toEqual([])
    })
  })
})

describe('API errors on the right field', () => {
  it('forwards the violations of a rejected change, as short strings only', async () => {
    const api = createFakeApi(() => ({
      status: 400,
      body: {
        message: 'These values are not valid: DB_POOL_SIZE', errorCode: 'config_invalid',
        violations: [{ key: 'DB_POOL_SIZE', message: 'must be at most 200' }, { key: 5, message: 'bad' }, { key: 'X', message: 7 }, 'oops', { key: 'RESEND_API_KEY', message: 'does not meet the requirements for this secret' }]
      }
    }))
    const upstream = createUpstream({ baseUrl: 'http://api.test', mode: 'off', keys: new KeyRing(300, 60), timeoutMs: 1000, fetch: api.fetch })
    const error = await upstream.request({ method: 'PUT', path: '/api/v1/system/config', body: {} }).catch((failure: unknown) => failure) as RpcFailure
    expect(error).toBeInstanceOf(RpcFailure)
    expect(error.details?.violations).toEqual([
      { key: 'DB_POOL_SIZE', message: 'must be at most 200' },
      { key: 'RESEND_API_KEY', message: 'does not meet the requirements for this secret' }
    ])
  })

  it('turns violations into messages on their settings', () => {
    const errors = violationErrors({
      violations: [
        { key: 'DB_POOL_SIZE', message: 'must be at most 200' },
        { key: 'WEB_BASE_URL', message: 'Invalid URL' },
        { key: 'EMAIL_FROM', message: 'ZodError: at [object Object] (src/config/env.ts)' },
        { key: 'DB_POOL_SIZE', message: 'second message is ignored' }
      ]
    })
    expect(errors.DB_POOL_SIZE).toBe('Value must be at most 200.')
    expect(errors.WEB_BASE_URL).toBe('Invalid URL.')
    expect(errors.EMAIL_FROM).toBe('This value is not valid.')
    expect(violationErrors(undefined)).toEqual({})
    expect(violationErrors({ violations: 'nope' })).toEqual({})
  })
})

describe('inputs and their limits', () => {
  it('checks whole numbers against the limits of the setting', () => {
    const pool = byKey('DB_POOL_SIZE')
    expect(valueIssue(pool, '20')).toBeNull()
    expect(valueIssue(pool, '1')).toBeNull()
    expect(valueIssue(pool, '200')).toBeNull()
    expect(valueIssue(pool, '0')).toBe('Use 1 to 200.')
    expect(valueIssue(pool, '201')).toBe('Use 1 to 200.')
    expect(valueIssue(pool, '1.5')).toBe('Enter a whole number.')
    expect(valueIssue(pool, '')).toBe('Enter a whole number.')
    expect(valueIssue(pool, 'ten')).toBe('Enter a whole number.')
    expect(valueIssue(byKey('NOTIFICATIONS_RETRY_INTERVAL_MS'), '-1')).toBe('Use 0 or more.')
    expect(valueIssue(item({ key: 'THROTTLE_TTL_MS' }), '999')).toBe('Use 1000 or more.')
    expect(valueIssue(item({ key: 'upstreamTimeoutMs', service: 'web' }), '120001')).toBe('Use 1000 to 120000.')
  })

  it('accepts only on or off for a switch, and only listed values for a choice', () => {
    expect(valueIssue(byKey('LOG_JSON'), 'true')).toBeNull()
    expect(valueIssue(byKey('LOG_JSON'), 'false')).toBeNull()
    expect(valueIssue(byKey('LOG_JSON'), 'yes')).toBe('Choose on or off.')
    expect(valueIssue(byKey('EMAIL_PROVIDER'), 'sendgrid')).toBeNull()
    expect(valueIssue(byKey('EMAIL_PROVIDER'), 'smtp')).toBe('Choose one of the listed values.')
  })

  it('checks addresses, lists, text and secrets', () => {
    expect(valueIssue(byKey('WEB_BASE_URL'), 'https://app.example.com')).toBeNull()
    expect(valueIssue(byKey('WEB_BASE_URL'), 'app.example.com')).toMatch(/full address/)
    expect(valueIssue(byKey('WEB_BASE_URL'), 'ftp://x.example')).toMatch(/http/)
    expect(valueIssue(byKey('CORS_ORIGINS'), 'https://a.example, https://b.example')).toBeNull()
    expect(valueIssue(byKey('CORS_ORIGINS'), '')).toBeNull()
    expect(valueIssue(byKey('CORS_ORIGINS'), ' , ,')).toBe('Enter at least one item.')
    expect(valueIssue(byKey('DB_HOST'), 'x'.repeat(4097))).toMatch(/at most 4096/)
    expect(valueIssue(byKey('DB_HOST'), 'a\nb')).toMatch(/control/)
    expect(valueIssue(byKey('RESEND_API_KEY'), '')).toBe('Enter the new secret, or cancel.')
    expect(valueIssue(byKey('RESEND_API_KEY'), 're_123')).toBeNull()
  })

  it('writes values in plain words', () => {
    expect(valueText(byKey('LOG_JSON'), 'true')).toBe('On')
    expect(valueText(byKey('LOG_JSON'), 'false')).toBe('Off')
    expect(valueText(byKey('CORS_ORIGINS'), 'https://a.example,https://b.example')).toBe('https://a.example, https://b.example')
    expect(valueText(byKey('CORS_ORIGINS'), '')).toBe('Empty list')
    expect(valueText(byKey('DB_HOST'), null)).toBe('Not set')
  })

  it('asks for a reason of at least 3 characters', () => {
    expect(reasonIssue('')).toMatch(/3 characters/)
    expect(reasonIssue('  ab ')).toMatch(/3 characters/)
    expect(reasonIssue('Fix')).toBeNull()
    expect(reasonIssue('x'.repeat(501))).toMatch(/500/)
  })
})

describe('the draft and the review', () => {
  it('keeps one entry per edited setting and drops it when the value is back to the current one', () => {
    let draft: ConfigDraft = {}
    draft = withDraftValue(byKey('DB_POOL_SIZE'), draft, '20')
    expect(draft).toEqual({ DB_POOL_SIZE: '20' })
    draft = withDraftValue(byKey('DB_POOL_SIZE'), draft, '10')
    expect(draft).toEqual({})
    draft = withDraftValue(byKey('CORS_ORIGINS'), draft, 'https://a.example, https://b.example')
    expect(draft).toEqual({})
    draft = withDraftValue(byKey('CORS_ORIGINS'), draft, 'https://a.example')
    expect(Object.keys(draft)).toEqual(['CORS_ORIGINS'])
    expect(withoutDraftValue(draft, 'CORS_ORIGINS')).toEqual({})
  })

  it('removes an override only when there is one', () => {
    expect(withDraftValue(byKey('DB_POOL_SIZE'), {}, null)).toEqual({})
    expect(withDraftValue(byKey('EMAIL_PROVIDER'), {}, null)).toEqual({ EMAIL_PROVIDER: null })
  })

  it('shows old and new for each change, flags risky ones and marks those that need a restart', () => {
    const review = buildReview(ITEMS, { DB_POOL_SIZE: '20', LOG_JSON: 'true', EMAIL_PROVIDER: null, CORS_ORIGINS: 'https://c.example' })
    expect(review.map(row => row.key)).toEqual(['CORS_ORIGINS', 'DB_POOL_SIZE', 'EMAIL_PROVIDER', 'LOG_JSON'])
    expect(review.find(row => row.key === 'DB_POOL_SIZE')).toMatchObject({ from: '10', to: '20', risk: expect.stringContaining('connections'), needsRestart: true })
    expect(review.find(row => row.key === 'LOG_JSON')).toMatchObject({ from: 'Off', to: 'On', risk: null, needsRestart: false })
    expect(review.find(row => row.key === 'EMAIL_PROVIDER')).toMatchObject({ action: 'remove', from: 'outbox', to: expect.stringContaining('Back to') })
    expect(review.find(row => row.key === 'CORS_ORIGINS')?.risk).toBeTruthy()
  })

  it('flags only the risky direction of a switch', () => {
    const otp = item({ key: 'OTP_LIMITS_ENABLED', type: 'bool', value: 'true' })
    expect(riskNote(otp, 'false')).toMatch(/one-time codes/)
    expect(riskNote(otp, 'true')).toBeNull()
    expect(riskNote(byKey('OTP_PEPPER'), 'new-pepper-value')).toMatch(/stop working/)
    expect(riskNote(byKey('LOG_JSON'), 'true')).toBeNull()
  })

  it('builds the request sorted, trimmed, with lists tidied', () => {
    const request = buildChangeRequest('api', ITEMS, { LOG_JSON: 'true', CORS_ORIGINS: ' https://c.example , https://d.example ,', GONE: '1' }, '  Tighten CORS  ')
    expect(request).toEqual({
      service: 'api',
      reason: 'Tighten CORS',
      changes: [{ key: 'CORS_ORIGINS', value: 'https://c.example,https://d.example' }, { key: 'LOG_JSON', value: 'true' }]
    })
  })

  it('forgets edits that no longer apply after a reload', () => {
    const next = pruneDraft(ITEMS, { DB_POOL_SIZE: '10', LOG_JSON: 'true', DB_HOST: 'x', UNKNOWN: '1', EMAIL_PROVIDER: null })
    expect(next).toEqual({ LOG_JSON: 'true', EMAIL_PROVIDER: null })
  })
})

describe('areas, search and filters', () => {
  const scope = { search: '', filters: NO_FILTERS, group: null as string | null, canWrite: true }
  const keys = (options: Partial<typeof scope>) => filterItems(ITEMS, { ...scope, ...options }).map(entry => entry.key)

  it('lists the areas that have settings, in order, with edit counts', () => {
    expect(groupCounts(ITEMS, { LOG_JSON: 'true' })).toEqual([
      { group: 'Security', count: 2, edited: 0 },
      { group: 'Notifications', count: 4, edited: 0 },
      { group: 'Database pool', count: 2, edited: 0 },
      { group: 'Observability', count: 1, edited: 1 }
    ])
  })

  it('searches the name, the description and the area', () => {
    expect(keys({ search: 'cors' })).toEqual(['CORS_ORIGINS'])
    expect(keys({ search: 'connections instance' })).toEqual(['DB_POOL_SIZE'])
    expect(keys({ search: 'otp pepper' })).toEqual(['OTP_PEPPER'])
    expect(keys({ search: 'observability' })).toEqual(['LOG_JSON'])
    expect(keys({ search: 'nothing like this' })).toEqual([])
  })

  it('filters by area, change, restart, secret and read-only', () => {
    expect(keys({ group: 'Observability' })).toEqual(['LOG_JSON'])
    expect(keys({ filters: { ...NO_FILTERS, changed: true } })).toEqual(['EMAIL_PROVIDER', 'CORS_ORIGINS', 'WEB_BASE_URL', 'RESEND_API_KEY', 'DB_HOST', 'NOTIFICATIONS_RETRY_INTERVAL_MS'])
    expect(keys({ filters: { ...NO_FILTERS, restart: true } })).not.toContain('LOG_JSON')
    expect(keys({ filters: { ...NO_FILTERS, secret: true } })).toEqual(['RESEND_API_KEY', 'OTP_PEPPER'])
    expect(keys({ filters: { ...NO_FILTERS, readonly: true } })).toEqual(['DB_HOST'])
    expect(keys({ filters: { ...NO_FILTERS, readonly: true }, canWrite: false })).toHaveLength(ITEMS.length)
    expect(keys({ search: 'secret', filters: { ...NO_FILTERS, secret: true } })).toEqual([])
  })

  it('says why a setting is read-only', () => {
    expect(readOnlyReason(byKey('DB_HOST'), true)).toMatch(/real environment/)
    expect(readOnlyReason(byKey('DB_POOL_SIZE'), true)).toBeNull()
    expect(readOnlyReason(byKey('DB_POOL_SIZE'), false)).toMatch(/view settings but not change/)
  })
})

describe('history, restore and approval', () => {
  const pending = { status: 'pending' as const, createdBy: { id: 'author' } }

  it('lets the author reject but not approve their own change', () => {
    expect(canDecide(pending, 'author', true)).toMatchObject({ approve: false, reject: true, why: expect.stringContaining('Another person') })
    expect(canDecide(pending, 'someone-else', true)).toEqual({ approve: true, reject: true, why: null })
    expect(canDecide(pending, 'someone-else', false)).toMatchObject({ approve: false, reject: false })
    expect(canDecide({ ...pending, status: 'applied' }, 'someone-else', true)).toMatchObject({ approve: false, reject: false })
  })

  it('allows restoring only an applied version, and only with the write permission', () => {
    expect(canRestore({ status: 'applied' }, true)).toBe(true)
    expect(canRestore({ status: 'applied' }, false)).toBe(false)
    for (const status of ['pending', 'rejected', 'superseded'] as const) expect(canRestore({ status }, true)).toBe(false)
  })

  it('writes old and new values for the history, with no override as its own word', () => {
    expect(changeText({ key: 'DB_POOL_SIZE', secret: false, from: '10', to: '20' })).toMatchObject({ from: '10', to: '20', summary: null })
    expect(changeText({ key: 'LOG_JSON', secret: false, from: null, to: 'true' })).toMatchObject({ from: 'No override' })
    expect(changeText({ key: 'LOG_JSON', secret: false, from: 'true', to: null })).toMatchObject({ to: 'No override' })
  })
})

describe('console availability', () => {
  const status = { approvals: 1 } as never
  const failure = (code: number, errorCode?: string) => new RpcError(code, 'x', { errorCode })

  it('is enabled when the API answers, whatever else is true', () => {
    expect(consoleAvailability({ permitted: true, status, error: null, loading: false })).toBe('enabled')
  })

  it('is denied without a console permission, and does not even wait for the API', () => {
    expect(consoleAvailability({ permitted: false, status: null, error: null, loading: true })).toBe('denied')
  })

  it('is disabled when the API has no console (its routes are not there)', () => {
    expect(consoleAvailability({ permitted: true, status: null, error: failure(404), loading: false })).toBe('disabled')
  })

  it('tells a blocked network address from a missing permission, and a fault from both', () => {
    expect(consoleAvailability({ permitted: true, status: null, error: failure(403, 'console_ip_not_allowed'), loading: false })).toBe('blocked')
    expect(consoleAvailability({ permitted: true, status: null, error: failure(403, 'forbidden'), loading: false })).toBe('denied')
    expect(consoleAvailability({ permitted: true, status: null, error: failure(502, 'upstream_unreachable'), loading: false })).toBe('unavailable')
    expect(consoleAvailability({ permitted: true, status: null, error: failure(0), loading: false })).toBe('unavailable')
  })

  it('is checking while the first answer is on its way', () => {
    expect(consoleAvailability({ permitted: true, status: null, error: null, loading: true })).toBe('checking')
  })
})

describe('servers', () => {
  const NOW = Date.parse('2026-12-14T10:00:00.000Z')
  const row = (n: number, overrides: Partial<ServiceInstance> = {}): ServiceInstance => ({
    id: `00000000-0000-4000-8000-00000000000${n}`, service: 'api', hostname: `api-${n}`, pid: 100 + n, version: '1.2.0', configVersion: 4, status: 'online',
    startedAt: '2026-12-14T08:00:00.000Z', lastSeenAt: '2026-12-14T10:00:00.000Z', uptimeSeconds: 7200, memoryMb: 180, restartRequestedAt: null, restartMode: null, current: n === 1, ...overrides
  })
  const requested = new Date(NOW).toISOString()
  const result = (mode: 'single' | 'rolling' | 'all', instances: number) => ({ requestId: 'r1', service: 'api' as const, mode, instances, requestedAt: requested })
  const flagged = (n: number, overrides: Partial<ServiceInstance> = {}) => row(n, { restartRequestedAt: requested, restartMode: 'rolling', ...overrides })
  const fresh = (n: number, secondsLater = 20) => row(n + 10, { startedAt: new Date(NOW + secondsLater * 1000).toISOString(), uptimeSeconds: 3 })

  it('says which servers still run an older configuration', () => {
    const rows = [row(1, { configVersion: 3 }), row(2, { configVersion: 5 }), row(3, { configVersion: 3, status: 'offline' })]
    expect(viewInstances(rows, 5, ['NOTIFICATIONS_RETRY_INTERVAL_MS']).map(entry => [entry.behind, entry.needsRestart])).toEqual([[true, true], [false, false], [false, false]])
    // Newer settings that all apply without a restart do not call for one.
    expect(viewInstances(rows, 5, []).map(entry => entry.needsRestart)).toEqual([false, false, false])
    // An account that cannot read settings only sees the version gap.
    expect(viewInstances(rows, 5, null)[0]!.needsRestart).toBe(true)
  })

  it('writes uptime in short words', () => {
    expect(formatUptime(42)).toBe('42 s')
    expect(formatUptime(600)).toBe('10 min')
    expect(formatUptime(7500)).toBe('2 h 5 min')
    expect(formatUptime(200_000)).toBe('2 d 7 h')
  })

  it('explains in one sentence why restart is off, and when it is not', () => {
    expect(restartOffReason({ available: true, reason: null }, true)).toBeNull()
    expect(restartOffReason({ available: false, reason: 'long text from the API' }, true)).toMatch(/RESTART_SUPERVISED=true/)
    expect(restartOffReason({ available: true, reason: null }, false)).toMatch(/not restart them/)
    expect((restartOffReason({ available: false, reason: null }, true)!.match(/\./g) ?? []).length).toBe(1)
  })

  it('tells people what they will notice', () => {
    const only = restartImpact({ service: 'api', mode: 'single', live: 1, targetIsCurrent: true })
    expect(only.level).toBe('warning')
    expect(only.lines.join(' ')).toMatch(/only running server/)
    expect(only.lines.join(' ')).toMatch(/lose its connection/)
    const one = restartImpact({ service: 'api', mode: 'single', live: 3, targetIsCurrent: false })
    expect(one.level).toBe('info')
    expect(one.lines.join(' ')).toMatch(/other 2 keep serving/)
    const rolling = restartImpact({ service: 'web', mode: 'rolling', live: 2, targetIsCurrent: false })
    expect(rolling.level).toBe('info')
    expect(rolling.lines[0]).toMatch(/next one waits/)
    expect(restartImpact({ service: 'web', mode: 'all', live: 2, targetIsCurrent: false }).level).toBe('warning')
  })

  describe('following a restart', () => {
    it('finishes when the servers asked to restart have stopped and as many new ones are online', () => {
      const before = [row(1), row(2)]
      let tracker = startRestart(result('rolling', 2), before, NOW)
      let view = currentView(tracker, NOW)
      expect(view.outcome).toBe('running')

      // The first server is asked and drains, the second waits its turn.
      ;({ tracker, view } = observeRestart(tracker, [flagged(1, { status: 'draining' }), flagged(2)], NOW + 2000))
      expect(view.outcome).toBe('running')
      expect(view.targets.map(target => target.phase)).toEqual(['draining', 'waiting'])
      expect(restartMessage(view)).toMatchObject({ title: 'Restarting', text: '0 of 2 back online.' })

      // The first one is back (a new instance); the second restarts.
      ;({ tracker, view } = observeRestart(tracker, [flagged(1, { status: 'offline' }), flagged(2, { status: 'restarting' }), fresh(1)], NOW + 25_000))
      expect(view.outcome).toBe('running')
      expect(view.back).toBe(1)
      expect(view.targets.map(target => target.phase)).toEqual(['stopped', 'restarting'])

      view = observeRestart(tracker, [flagged(1, { status: 'offline' }), flagged(2, { status: 'offline' }), fresh(1), fresh(2, 40)], NOW + 45_000).view
      expect(view.outcome).toBe('finished')
      expect(isSettled(view)).toBe(true)
      expect(restartMessage(view)).toMatchObject({ title: 'Restart finished', color: 'success' })
    })

    it('survives the API being unreachable, then finishes when it answers again', () => {
      let tracker = startRestart(result('all', 1), [row(1)], NOW)
      let view = observeRestart(tracker, [flagged(1, { status: 'draining' })], NOW + 2000)
      tracker = view.tracker
      for (const seconds of [4, 8, 20, 40]) {
        view = observeRestart(tracker, null, NOW + seconds * 1000)
        tracker = view.tracker
        expect(view.view.outcome).toBe('running')
        expect(view.view.waitingForApi).toBe(true)
        expect(restartMessage(view.view).title).toBe('Waiting for the server to come back')
      }
      view = observeRestart(tracker, [flagged(1, { status: 'offline' }), fresh(1, 30)], NOW + 50_000)
      expect(view.view.outcome).toBe('finished')
      expect(view.view.waitingForApi).toBe(false)
    })

    it('stalls when the API stays unreachable too long', () => {
      let tracker = startRestart(result('all', 1), [row(1)], NOW)
      let view = observeRestart(tracker, null, NOW + 1000)
      tracker = view.tracker
      view = observeRestart(tracker, null, NOW + 1000 + RESTART_STALL_MS - 1)
      expect(view.view.outcome).toBe('running')
      view = observeRestart(view.tracker, null, NOW + 1000 + RESTART_STALL_MS + 1)
      expect(view.view).toMatchObject({ outcome: 'stalled', stalledReason: 'unreachable' })
      expect(restartMessage(view.view).text).toMatch(/process manager/)
    })

    it('stalls when nothing changes for too long, but a slow rolling restart that keeps moving does not', () => {
      let tracker = startRestart(result('rolling', 2), [row(1), row(2)], NOW)
      let step = observeRestart(tracker, [flagged(1), flagged(2)], NOW + 1000)
      tracker = step.tracker
      step = observeRestart(tracker, [flagged(1), flagged(2)], NOW + RESTART_STALL_MS - 1)
      expect(step.view.outcome).toBe('running')
      step = observeRestart(step.tracker, [flagged(1), flagged(2)], NOW + RESTART_STALL_MS + 1)
      expect(step.view).toMatchObject({ outcome: 'stalled', stalledReason: 'no_progress' })

      // Progress restarts the clock.
      let moving = startRestart(result('rolling', 2), [row(1), row(2)], NOW)
      let result1 = observeRestart(moving, [flagged(1, { status: 'draining' }), flagged(2)], NOW + 100_000)
      moving = result1.tracker
      result1 = observeRestart(moving, [flagged(1, { status: 'draining' }), flagged(2)], NOW + 100_000 + RESTART_STALL_MS - 1)
      expect(result1.view.outcome).toBe('running')
    })

    it('stalls at once when the API gives up (a server is no longer asked to restart)', () => {
      const tracker = startRestart(result('rolling', 2), [row(1), row(2)], NOW)
      const step = observeRestart(tracker, [flagged(1, { status: 'offline' }), row(2), fresh(1)], NOW + 70_000)
      expect(step.view).toMatchObject({ outcome: 'stalled', stalledReason: 'cancelled' })
      expect(step.view.targets.map(target => target.phase)).toEqual(['stopped', 'cancelled'])
      expect(restartMessage(step.view)).toMatchObject({ title: 'Restart stopped', color: 'error' })
    })

    it('follows one server, and ignores instances of the other service', () => {
      const before = [row(1), row(2), row(3, { service: 'web' })]
      const tracker = startRestart(result('single', 1), before, NOW, row(2).id)
      expect(tracker.targetIds).toEqual([row(2).id])
      const step = observeRestart(tracker, [row(1), flagged(2, { status: 'offline' }), row(3, { service: 'web' }), fresh(2), fresh(3)], NOW + 30_000)
      expect(step.view.outcome).toBe('finished')
      expect(step.view.targets).toHaveLength(1)
    })

    it('does not count an instance that started before the request as the restarted one', () => {
      const tracker = startRestart(result('single', 1), [row(1)], NOW, row(1).id)
      const oldNewcomer = row(9, { startedAt: new Date(NOW - 600_000).toISOString() })
      const step = observeRestart(tracker, [flagged(1, { status: 'offline' }), oldNewcomer], NOW + 30_000)
      expect(step.view.outcome).toBe('running')
      expect(step.view.back).toBe(0)
    })
  })
})
