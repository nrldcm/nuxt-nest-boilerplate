import { describe, expect, it } from 'vitest'
import { isReadOnly, runBatch } from '../../server/rpc/batch'
import { opSchemas, type RpcEnvelope } from '../../shared/rpc/contract'

const ok = (data: unknown): RpcEnvelope => ({ ok: true, data })

describe('server batch execution', () => {
  it('classifies reads and writes from the registry', () => {
    const reads = Object.keys(opSchemas).filter(isReadOnly)
    expect(reads).toEqual(expect.arrayContaining(['users.list', 'users.get', 'roles.list', 'auth.me', 'auth.mfaStatus', 'auditLogs.summary', 'policies.attributes', 'permissions.list']))
    for (const write of ['auth.login', 'auth.logout', 'auth.logoutAll', 'auth.changePassword', 'auth.mfaEnroll', 'auth.mfaConfirm', 'users.create', 'users.delete', 'users.setRoles', 'policies.simulate', 'roles.updateGrants']) {
      expect(isReadOnly(write), write).toBe(false)
    }
  })

  it('returns results in call order', async () => {
    const results = await runBatch(
      [{ op: 'users.list', input: 1 }, { op: 'users.create', input: 2 }, { op: 'roles.list', input: 3 }],
      { execute: async (op, input) => ok({ op, input }) }
    )
    expect(results).toEqual([ok({ op: 'users.list', input: 1 }), ok({ op: 'users.create', input: 2 }), ok({ op: 'roles.list', input: 3 })])
  })

  it('runs reads concurrently and writes one at a time, in order', async () => {
    const log: string[] = []
    let active = 0
    let peak = 0
    const execute = async (op: string) => {
      active++
      peak = Math.max(peak, active)
      log.push(`start ${op}`)
      await new Promise(resolve => setTimeout(resolve, 15))
      log.push(`end ${op}`)
      active--
      return ok(op)
    }

    await runBatch([{ op: 'users.list' }, { op: 'roles.list' }, { op: 'permissions.list' }], { execute })
    expect(peak).toBe(3)

    log.length = 0
    peak = 0
    await runBatch([{ op: 'users.create' }, { op: 'users.setRoles' }, { op: 'users.delete' }], { execute })
    expect(peak).toBe(1)
    expect(log).toEqual(['start users.create', 'end users.create', 'start users.setRoles', 'end users.setRoles', 'start users.delete', 'end users.delete'])

    log.length = 0
    await runBatch([{ op: 'users.list' }, { op: 'users.create' }, { op: 'users.get' }], { execute })
    expect(log).toEqual(['start users.list', 'end users.list', 'start users.create', 'end users.create', 'start users.get', 'end users.get'])
  })

  it('isolates failures: an error envelope or a crash in one operation does not touch the others', async () => {
    const results = await runBatch(
      [{ op: 'users.list' }, { op: 'users.get' }, { op: 'users.create' }, { op: 'roles.list' }, { op: 'users.delete' }],
      {
        execute: async (op) => {
          if (op === 'users.get') return { ok: false, status: 403, message: 'Forbidden', errorCode: 'forbidden' }
          if (op === 'users.create') throw new Error('database password is hunter2')
          return ok(op)
        }
      }
    )
    expect(results[0]).toEqual(ok('users.list'))
    expect(results[1]).toEqual({ ok: false, status: 403, message: 'Forbidden', errorCode: 'forbidden' })
    expect(results[2]).toEqual({ ok: false, status: 500, message: 'Something went wrong on the server.', errorCode: 'internal_error' })
    expect(JSON.stringify(results)).not.toContain('hunter2')
    expect(results[3]).toEqual(ok('roles.list'))
    expect(results[4]).toEqual(ok('users.delete'))
  })

  it('applies the rate limit per operation without running the rejected ones', async () => {
    const ran: string[] = []
    const results = await runBatch(
      [{ op: 'users.list' }, { op: 'roles.list' }, { op: 'users.create' }, { op: 'permissions.list' }],
      {
        execute: async (op) => {
          ran.push(op)
          return ok(op)
        },
        admit: index => index < 2
      }
    )
    expect(ran).toEqual(['users.list', 'roles.list'])
    expect(results[2]).toMatchObject({ ok: false, status: 429, errorCode: 'rate_limited' })
    expect(results[3]).toMatchObject({ ok: false, status: 429, errorCode: 'rate_limited' })
  })

  it('keeps per-operation validation: an invalid input fails only that operation', async () => {
    const { executeOpForTest } = await import('./helpers/execute-op')
    const results = await runBatch(
      [{ op: 'users.get', input: { id: 'nope' } }, { op: 'nope.nope', input: {} }, { op: 'auth.me', input: { extra: 1 } }],
      { execute: executeOpForTest }
    )
    expect(results.map(r => (r.ok ? 'ok' : r.errorCode))).toEqual(['validation_failed', 'unknown_operation', 'validation_failed'])
  })
})
