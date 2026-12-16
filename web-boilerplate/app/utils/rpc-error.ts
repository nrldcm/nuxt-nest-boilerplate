import type { RpcEnvelope } from '#shared/rpc/contract'

export class RpcError extends Error {
  status: number
  errorCode?: string
  requestId?: string
  messages: string[]
  details?: Record<string, unknown>

  constructor(status: number, messages: string | string[], options: { errorCode?: string, requestId?: string, details?: Record<string, unknown> } = {}) {
    const list = Array.isArray(messages) ? messages : [messages]
    super(list.join('; '))
    this.name = 'RpcError'
    this.status = status
    this.messages = list
    this.errorCode = options.errorCode
    this.requestId = options.requestId
    this.details = options.details
  }
}

export function errorFromEnvelope(envelope: Extract<RpcEnvelope, { ok: false }>): RpcError {
  return new RpcError(envelope.status, envelope.message, { errorCode: envelope.errorCode, requestId: envelope.requestId, details: envelope.details })
}

export interface ErrorInfo {
  status: number
  title: string
  message: string
  messages: string[]
  requestId?: string
  errorCode?: string
  details?: Record<string, unknown>
  fieldErrors: Record<string, string>
}

/** Refusals that have a way out: say what it is instead of "not allowed". Keyed by status and error code. */
const WAY_OUT: Record<string, { title: string, message: string }> = {
  '403 mfa_method_unavailable': {
    title: 'Set up a verification method first',
    message: 'This needs you to confirm it is you. Add a method in Profile & security, under Sign-in methods, then try again.'
  }
}

const FIELD_LINE = /^([A-Za-z0-9_$.[\]-]+): (.+)$/

const TITLES: Record<number, string> = {
  0: 'Connection problem',
  400: 'Check your input',
  401: 'Signed out',
  403: 'Not allowed',
  404: 'Not found',
  409: 'Could not save',
  413: 'Too large',
  423: 'Account locked',
  429: 'Too many attempts'
}

/** Plain-language fallbacks, shown whenever the server's own wording is not fit for people. */
const GENERIC: Record<number, string> = {
  0: 'We could not reach the server. Check your connection and try again.',
  400: 'Some of the information is not valid. Check it and try again.',
  401: 'Your session has ended. Sign in again to continue.',
  403: 'You do not have permission to do this.',
  404: 'We could not find what you were looking for.',
  409: 'This could not be saved because something changed in the meantime. Reload and try again.',
  413: 'That is too large to send.',
  423: 'This account is temporarily locked. Try again later.',
  429: 'Too many attempts. Wait a moment and try again.'
}
const GENERIC_UNAVAILABLE = 'The service is temporarily unavailable. Try again in a moment.'
const GENERIC_OTHER = 'Something went wrong. Try again in a moment.'
const GENERIC_FIELD = 'This value is not valid.'

/**
 * Wording that reads as a technical detail rather than a sentence for people: ids, permission
 * codes, snake_case codes, code-like punctuation, parenthesised reasons, links and internals.
 */
const TECHNICAL = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\b[a-z][\w-]*:[a-z*][\w*-]*|\b[a-z]+_[a-z_]+\b|[{}[\]<>`|\\]|\([^)]*\)|https?:\/\/|\b(error|exception|stack|sql|query|null|undefined|nan|econn\w*|etimedout|jwe|jwt|rpc|upstream|api)\b/i

/** Whether a server message can be shown to people as it is. */
export function isPresentable(text: string): boolean {
  const trimmed = text.trim()
  return trimmed.length > 0 && trimmed.length <= 200 && !TECHNICAL.test(trimmed)
}

function genericMessage(status: number): string {
  if (status >= 502 && status <= 504) return GENERIC_UNAVAILABLE
  return GENERIC[status] ?? GENERIC_OTHER
}

export function parseFieldErrors(messages: string[]): Record<string, string> {
  const fields: Record<string, string> = {}
  for (const line of messages) {
    const match = FIELD_LINE.exec(line)
    if (match && !(match[1]! in fields)) fields[match[1]!] = isPresentable(match[2]!) ? match[2]! : GENERIC_FIELD
  }
  return fields
}

export function describeError(error: unknown): ErrorInfo {
  let status = 500
  let messages: string[] = ['Something went wrong.']
  let requestId: string | undefined
  let errorCode: string | undefined
  let details: Record<string, unknown> | undefined

  if (error instanceof RpcError) {
    ({ status, messages, requestId, errorCode, details } = error)
  } else if (error && typeof error === 'object') {
    const e = error as { statusCode?: number, message?: string, data?: { messages?: string[], requestId?: string, errorCode?: string, details?: Record<string, unknown> } }
    status = e.statusCode ?? 500
    messages = e.data?.messages?.length ? e.data.messages : [e.message ?? messages[0]!]
    requestId = e.data?.requestId
    errorCode = e.data?.errorCode
    details = e.data?.details
  }

  const fieldErrors = status === 400 ? parseFieldErrors(messages) : {}
  const general = messages.filter(m => !(status === 400 && FIELD_LINE.test(m)))
  // Server faults never show their wording; client faults do only when it reads as plain language.
  const shown = status === 0 || status >= 500 ? [] : general.filter(isPresentable)
  const wayOut = WAY_OUT[`${status} ${errorCode}`]
  if (wayOut) return { status, ...wayOut, messages, requestId, errorCode, details, fieldErrors }
  const message = shown.length
    ? shown.join(' ')
    : Object.keys(fieldErrors).length ? 'Check the highlighted fields and try again.' : genericMessage(status)
  return { status, title: TITLES[status] ?? 'Something went wrong', message, messages, requestId, errorCode, details, fieldErrors }
}

export interface DevErrorLog {
  op: string
  status: number
  errorCode?: string
  requestId?: string
  messages: string[]
  details?: Record<string, unknown>
}

/**
 * What developers see in the console when a call fails (development only; callers guard with `import.meta.dev`).
 * Never takes the input, so passwords and codes cannot end up in it.
 */
export function devErrorLog(op: string, error: unknown): DevErrorLog {
  const { status, errorCode, requestId, messages, details } = describeError(error)
  return { op, status, errorCode, requestId, messages, details }
}

export function isConflict(error: unknown): boolean {
  return describeError(error).status === 409
}

export function isStepUpRequired(error: unknown): boolean {
  const info = describeError(error)
  return info.status === 403 && info.errorCode === 'step_up_required'
}

export function isMaintenance(error: unknown): boolean {
  const info = describeError(error)
  return info.status === 503 && info.errorCode === 'maintenance'
}

export function retryAfterOf(error: unknown): number | undefined {
  const value = describeError(error).details?.retryAfter
  return typeof value === 'number' && value >= 0 ? value : undefined
}

export function isSessionError(error: unknown): boolean {
  const info = describeError(error)
  return info.status === 401 && (info.errorCode === 'session_expired' || info.errorCode === 'unauthenticated')
}
