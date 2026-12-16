export class RpcFailure extends Error {
  status: number
  errorCode?: string
  requestId?: string
  messages: string | string[]
  details?: Record<string, unknown>
  upstreamBody?: Record<string, unknown>

  constructor(status: number, message: string | string[], options: { errorCode?: string, requestId?: string, details?: Record<string, unknown>, upstreamBody?: Record<string, unknown> } = {}) {
    super(Array.isArray(message) ? message.join('; ') : message)
    this.name = 'RpcFailure'
    this.status = status
    this.messages = message
    this.errorCode = options.errorCode
    this.requestId = options.requestId
    this.details = options.details
    this.upstreamBody = options.upstreamBody
  }
}

export function sessionExpired(): RpcFailure {
  return new RpcFailure(401, 'Your session has expired. Sign in again.', { errorCode: 'session_expired' })
}

export function unauthenticated(): RpcFailure {
  return new RpcFailure(401, 'Sign in to continue.', { errorCode: 'unauthenticated' })
}
