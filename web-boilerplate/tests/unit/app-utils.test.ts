import { describe, expect, it } from 'vitest'
import { buildDiff } from '../../app/utils/diff'
import { formatPercent, parseJsonObject, safeRedirect } from '../../app/utils/format'
import { grantsFromRows, newRow, rowsFromGrants } from '../../app/utils/grants'
import { allowedFields, grantsAllow, grantsAllowAny, patternMatches } from '../../app/utils/permissions'
import { RpcError, describeError, isConflict, isSessionError, parseFieldErrors } from '../../app/utils/rpc-error'

describe('permissions', () => {
  it('matches exact codes and wildcards', () => {
    expect(patternMatches('*', 'users:read')).toBe(true)
    expect(patternMatches('users:*', 'users:read')).toBe(true)
    expect(patternMatches('users:*', 'roles:read')).toBe(false)
    expect(patternMatches('users:read', 'users:read')).toBe(true)
    expect(patternMatches('users:read', 'users:readonly')).toBe(false)
    expect(patternMatches('users:', 'users:read')).toBe(false)
  })

  it('evaluates grant lists', () => {
    const grants = [{ permission: 'users:read' }, { permission: 'audit-logs:*' }]
    expect(grantsAllow(grants, 'users:read')).toBe(true)
    expect(grantsAllow(grants, 'users:delete')).toBe(false)
    expect(grantsAllow(grants, 'audit-logs:read')).toBe(true)
    expect(grantsAllow(undefined, 'users:read')).toBe(false)
    // A super admin holds "*": everything except the system tools.
    expect(grantsAllow([{ permission: '*' }], 'settings:update')).toBe(true)
    for (const code of ['system:config:read', 'system:config:write', 'system:restart', 'system:schedule']) {
      expect(grantsAllow([{ permission: '*' }], code)).toBe(false)
      expect(grantsAllow([{ permission: 'system:*' }], code)).toBe(true)
    }
    expect(grantsAllowAny(grants, ['roles:read', 'users:read'])).toBe(true)
    expect(grantsAllowAny(grants, ['roles:read'])).toBe(false)
  })

  it('computes which fields a user may update', () => {
    const all = ['email', 'firstName', 'lastName', 'department']
    const limited = [{ permission: 'users:update', role: 'user', condition: null, fields: ['firstName', 'lastName'] }]
    expect(allowedFields(limited, 'users:update', all)).toEqual(['firstName', 'lastName'])
    expect(allowedFields([...limited, { permission: 'users:*', role: 'admin', condition: null, fields: null }], 'users:update', all)).toEqual(all)
    expect(allowedFields([], 'users:update', all)).toEqual([])
  })
})

describe('API errors', () => {
  it('splits validation messages into field errors', () => {
    expect(parseFieldErrors(['email: must be a valid email address', 'grants.0.permission: unknown permission code', 'plain message'])).toEqual({
      'email': 'must be a valid email address',
      'grants.0.permission': 'unknown permission code'
    })
  })

  it('describes RpcError instances', () => {
    const info = describeError(new RpcError(400, ['email: bad', 'something general'], { errorCode: 'validation_failed', requestId: 'r1' }))
    expect(info).toMatchObject({ status: 400, title: 'Check your input', requestId: 'r1', fieldErrors: { email: 'bad' } })
    expect(info.message).toBe('something general')
  })

  it('describes errors serialised through the Nuxt payload', () => {
    const info = describeError({ statusCode: 409, message: 'Conflict', data: { messages: ['changed elsewhere'], requestId: 'r2', errorCode: 'conflict' } })
    expect(info).toMatchObject({ status: 409, message: 'changed elsewhere', requestId: 'r2', errorCode: 'conflict' })
    expect(isConflict({ statusCode: 409 })).toBe(true)
    expect(isConflict(new RpcError(400, 'x'))).toBe(false)
  })

  it('detects expired sessions but not failed sign-ins', () => {
    expect(isSessionError(new RpcError(401, 'x', { errorCode: 'session_expired' }))).toBe(true)
    expect(isSessionError(new RpcError(401, 'x', { errorCode: 'unauthenticated' }))).toBe(true)
    expect(isSessionError(new RpcError(401, 'Invalid credentials'))).toBe(false)
  })

  it('says how to continue when the person has no verification method yet', () => {
    const info = describeError(new RpcError(403, 'Set up a verification method (authenticator app, SMS or email) to continue', { errorCode: 'mfa_method_unavailable' }))
    expect(info.title).toBe('Set up a verification method first')
    expect(info.message).toContain('Sign-in methods')
    expect(describeError(new RpcError(403, 'Missing permission users:read')).message).toBe('You do not have permission to do this.')
  })

  it('falls back for unknown error shapes', () => {
    expect(describeError(undefined).status).toBe(500)
    expect(describeError('boom').message).toBe('Something went wrong. Try again in a moment.')
  })

  describe('only shows plain wording to people', () => {
    it('never shows request ids, error codes or server wording for server faults', () => {
      const info = describeError(new RpcError(502, 'The API response failed verification (bad_tag)', { errorCode: 'upstream_decryption_failed', requestId: 'd0831c44-20bc-454d-b87e-28a2dc57f9fb' }))
      expect(info.message).toBe('The service is temporarily unavailable. Try again in a moment.')
      expect(info.title).toBe('Something went wrong')
      expect(describeError(new RpcError(500, 'QueryFailedError: relation "users" does not exist')).message).toBe('Something went wrong. Try again in a moment.')
      expect(describeError(new RpcError(0, 'Network error.', { errorCode: 'network' })).message).toMatch(/could not reach the server/)
    })

    it('keeps plain client-error wording', () => {
      expect(describeError(new RpcError(401, 'Invalid email or password')).message).toBe('Invalid email or password')
      expect(describeError(new RpcError(409, 'A user with this email already exists')).message).toBe('A user with this email already exists')
    })

    it.each([
      ['permission codes', 403, 'You cannot assign role powerful: it grants permissions you do not hold: users:delete', 'You do not have permission to do this.'],
      ['ids', 404, 'User 0f8fad5b-d9cb-469f-a165-70867728950e not found', 'We could not find what you were looking for.'],
      ['snake_case codes', 429, 'otp_cooldown', 'Too many attempts. Wait a moment and try again.'],
      ['internals', 400, 'Cannot read properties of undefined', 'Some of the information is not valid. Check it and try again.']
    ])('replaces client-error wording with %s by a generic message', (_label, status, raw, expected) => {
      expect(describeError(new RpcError(status, raw)).message).toBe(expected)
    })

    it('replaces technical field messages and points at the fields', () => {
      const info = describeError(new RpcError(400, ['grants.0.condition: unknown attribute resource.x_y', 'email: must be a valid email address']))
      expect(info.fieldErrors).toEqual({ 'grants.0.condition': 'This value is not valid.', 'email': 'must be a valid email address' })
      expect(info.message).toBe('Check the highlighted fields and try again.')
    })

    it('hides the JSON parser message', () => {
      const result = parseJsonObject('{"a":')
      expect(result.ok).toBe(false)
      expect(!result.ok && result.error).not.toMatch(/position|token|Unexpected/i)
    })
  })
})

describe('diff', () => {
  it('reads users:update details', () => {
    expect(buildDiff({ changed: { firstName: { from: 'A', to: 'B' } } })).toEqual([{ key: 'firstName', before: 'A', after: 'B', changed: true }])
  })

  it('reads from/to details', () => {
    expect(buildDiff({ from: ['a'], to: ['a', 'b'] })).toEqual([{ key: 'value', before: ['a'], after: ['a', 'b'], changed: true }])
  })

  it('reads before and changes', () => {
    const rows = buildDiff({ before: { enabled: true, name: 'x' }, changes: { enabled: false } })
    expect(rows).toEqual([{ key: 'enabled', before: true, after: false, changed: true }])
  })

  it('returns null when there is nothing comparable', () => {
    expect(buildDiff({ reason: 'x' })).toBeNull()
    expect(buildDiff(null)).toBeNull()
  })
})

describe('grants editor model', () => {
  it('round-trips grants with conditions and fields', () => {
    const grants = [
      { permission: 'users:read', condition: { attr: 'resource.department', op: 'eq', value: { ref: 'subject.department' } } },
      { permission: 'users:update', fields: ['firstName', 'lastName'] },
      { permission: 'roles:read' }
    ]
    const result = grantsFromRows(rowsFromGrants(grants))
    expect(result).toEqual({ ok: true, grants })
  })

  it('reports row errors', () => {
    const rows = [
      newRow({ permission: 'users:read' }),
      newRow({ permission: 'users:read' }),
      newRow({ permission: '' }),
      newRow({ permission: 'roles:read', conditionText: '{ nope' })
    ]
    const result = grantsFromRows(rows)
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(Object.keys(result.errors)).toEqual(['1', '2', '3'])
      expect(result.errors[3]).toMatch(/not valid JSON/)
    }
  })

  it('does not save a condition that is not finished', () => {
    const result = grantsFromRows([newRow({ permission: 'users:read', problem: 'Choose a value.' })])
    expect(result).toEqual({ ok: false, errors: { 0: 'Finish the condition: Choose a value.' } })
  })
})

describe('format helpers', () => {
  it('only allows local redirects', () => {
    expect(safeRedirect('/users?page=2')).toBe('/users?page=2')
    for (const value of ['//evil.example', 'https://evil.example', '/\\evil.example', 'javascript:alert(1)', undefined, 5]) {
      expect(safeRedirect(value)).toBe('/')
    }
  })

  it('rejects redirects a URL parser would turn into another site', () => {
    const bad = ['/\t/evil.example', '/\n/evil.example', '/\r/evil.example', '/\r\n/evil.example', '/\u0000/evil.example', '/\u007f/evil.example', '/users\t', '/users?next=a\nb', '/\u0085/evil.example', '//', '//evil.example', '/\\', '/\\evil.example', '/users\\..\\x', '\t//evil.example', ' //evil.example', 'users']
    for (const value of bad) expect(safeRedirect(value), JSON.stringify(value)).toBe('/')
    for (const value of ['/', '/users', '/users?page=2&q=a%20b#top', '/audit-trail?resourceType=users', '/a%09b', '/%2F/evil.example', '/oauth2/continue']) expect(safeRedirect(value)).toBe(value)
  })

  it('parses optional JSON', () => {
    expect(parseJsonObject('')).toEqual({ ok: true, value: null })
    expect(parseJsonObject('{"a":1}')).toEqual({ ok: true, value: { a: 1 } })
    expect(parseJsonObject('{').ok).toBe(false)
  })

  it('formats percentages', () => {
    expect(formatPercent(0.5)).toBe('50.0%')
    expect(formatPercent(0.001)).toBe('0.10%')
    expect(formatPercent(0)).toBe('0.0%')
  })
})
