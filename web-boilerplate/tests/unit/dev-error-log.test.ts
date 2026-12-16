import { describe, expect, it } from 'vitest'
import { RpcError, describeError, devErrorLog } from '../../app/utils/rpc-error'

describe('devErrorLog', () => {
  const error = new RpcError(401, 'Invalid credentials for user@example.com', {
    errorCode: 'invalid_credentials',
    requestId: 'req-123',
    details: { attemptsLeft: 2 }
  })

  it('carries op, status, errorCode, requestId, messages and details', () => {
    expect(devErrorLog('auth.login', error)).toEqual({
      op: 'auth.login',
      status: 401,
      errorCode: 'invalid_credentials',
      requestId: 'req-123',
      messages: ['Invalid credentials for user@example.com'],
      details: { attemptsLeft: 2 }
    })
  })

  it('has no input to leak: it takes only the op and the error', () => {
    expect(devErrorLog).toHaveLength(2)
    const text = JSON.stringify(devErrorLog('auth.login', error))
    expect(text).not.toContain('password')
  })

  it('handles non-RPC errors', () => {
    const log = devErrorLog('users.list', { statusCode: 500, message: 'boom', data: { requestId: 'r1', errorCode: 'internal_error' } })
    expect(log).toMatchObject({ op: 'users.list', status: 500, requestId: 'r1', errorCode: 'internal_error', messages: ['boom'] })
  })

  it('does not change what people see', () => {
    const server = new RpcError(500, 'SQL exploded', { errorCode: 'internal_error' })
    expect(describeError(server).message).toBe('Something went wrong. Try again in a moment.')
  })
})
