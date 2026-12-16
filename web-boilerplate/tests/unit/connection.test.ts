import { describe, expect, it } from 'vitest'
import { isConnectionError, reconnectDelaySeconds } from '../../app/utils/connection'
import { RpcError } from '../../app/utils/rpc-error'

describe('isConnectionError', () => {
  it('is true when the system could not be reached at all', () => {
    expect(isConnectionError(new RpcError(0, 'Network error', { errorCode: 'network' }))).toBe(true)
    expect(isConnectionError(new RpcError(502, 'The API is unreachable.', { errorCode: 'upstream_unreachable' }))).toBe(true)
    expect(isConnectionError(new RpcError(502, 'The API could not produce a response.', { errorCode: 'upstream_error' }))).toBe(true)
    expect(isConnectionError(new RpcError(504, 'Gateway timeout'))).toBe(true)
  })

  it('is false for answers the system gave on purpose', () => {
    expect(isConnectionError(new RpcError(401, 'Sign in', { errorCode: 'session_expired' }))).toBe(false)
    expect(isConnectionError(new RpcError(403, 'Not allowed'))).toBe(false)
    expect(isConnectionError(new RpcError(503, 'Maintenance', { errorCode: 'maintenance' }))).toBe(false)
    expect(isConnectionError(new RpcError(503, 'Off', { errorCode: 'feature_disabled' }))).toBe(false)
    expect(isConnectionError(new RpcError(502, 'Bad answer', { errorCode: 'upstream_decryption_failed' }))).toBe(false)
  })
})

describe('reconnectDelaySeconds', () => {
  it('tries again soon, then settles at every 30 seconds', () => {
    expect([0, 1, 2, 3, 4, 9].map(reconnectDelaySeconds)).toEqual([3, 5, 10, 20, 30, 30])
  })
})
