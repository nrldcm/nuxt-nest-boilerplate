import type { H3Event } from 'h3'
import { RPC_HEADER } from '../../../shared/rpc/contract'
import { runBatch } from '../../rpc/batch'
import { executeOp } from '../../rpc/execute'
import { TransportError, openRequest, sealResponse } from '../../rpc/transport'
import { getEnv } from '../../utils/env'
import { checkCsrf } from '../../utils/request-guard'
import { getRuntime } from '../../utils/runtime'
import { getAppSession, requestIpOf } from '../../utils/session'

const MAX_BODY_BYTES = 1024 * 1024

function plain(event: H3Event, status: number, body: Record<string, unknown>) {
  setResponseStatus(event, status)
  setResponseHeader(event, 'content-type', 'application/json; charset=utf-8')
  return body
}

export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'cache-control', 'no-store')
  const env = getEnv()
  const runtime = getRuntime()

  const csrf = checkCsrf({
    method: event.method,
    headers: getRequestHeaders(event) as Record<string, string | undefined>,
    allowedOrigins: env.allowedOrigins,
    requiredHeader: RPC_HEADER
  })
  if (!csrf.ok) return plain(event, 403, { errorCode: 'request_rejected' })

  const ip = requestIpOf(event) ?? 'unknown'
  const limit = runtime.rateLimiter.consume(ip)
  if (!limit.allowed) {
    setResponseHeader(event, 'retry-after', limit.retryAfterSeconds)
    return plain(event, 429, { errorCode: 'rate_limited' })
  }

  const declared = Number(getRequestHeader(event, 'content-length') ?? 0)
  if (declared > MAX_BODY_BYTES) return plain(event, 413, { errorCode: 'payload_too_large' })
  const raw = await readRawBody(event, 'utf8')
  if (!raw || raw.length > MAX_BODY_BYTES) return plain(event, 400, { errorCode: 'bad_request' })

  let opened
  try {
    opened = await openRequest(raw.trim(), runtime.rpcKeys, runtime.replay)
  } catch (error) {
    if (error instanceof TransportError && error.code === 'stale_key') {
      return plain(event, 400, { errorCode: 'rpc_key_stale', key: (await runtime.rpcKeys.getCurrent()).publicJwk })
    }
    return plain(event, 400, { errorCode: 'bad_request' })
  }

  await getAppSession(event).catch(() => undefined)
  const results = await runBatch(opened.calls, {
    execute: (op, input) => executeOp(event, op, input),
    admit: index => index === 0 || runtime.rateLimiter.consume(ip).allowed
  })
  setResponseHeader(event, 'content-type', 'application/jose; charset=utf-8')
  return await sealResponse(results, opened)
})
