import type { H3Event } from 'h3'
import { opSchemas, type RpcEnvelope } from '../../shared/rpc/contract'
import { getEnv } from '../utils/env'
import { logServer } from '../utils/log-file'
import { RpcFailure } from '../utils/errors'
import { getRuntime } from '../utils/runtime'
import { ensureDeviceId } from '../utils/device'
import { createHumanCheck } from '../utils/human'
import { getOAuthFlow, type OAuthFlowData } from '../utils/oauth-flow'
import { clientInfoOf, getAuthedClient, getAppSession } from '../utils/session'
import type { OpContext } from './context'
import { handlers } from './registry'

type AnyHandler = (ctx: OpContext, input: unknown) => Promise<unknown>

function failureEnvelope(failure: RpcFailure): RpcEnvelope {
  return {
    ok: false,
    status: failure.status,
    message: failure.messages,
    ...(failure.errorCode ? { errorCode: failure.errorCode } : {}),
    ...(failure.requestId ? { requestId: failure.requestId } : {}),
    ...(failure.details ? { details: failure.details } : {})
  }
}

export async function executeOp(event: H3Event, name: string, rawInput: unknown): Promise<RpcEnvelope> {
  try {
    if (!Object.hasOwn(opSchemas, name)) {
      throw new RpcFailure(404, 'Unknown operation', { errorCode: 'unknown_operation' })
    }
    const schema = opSchemas[name as keyof typeof opSchemas]
    const parsed = schema.safeParse(rawInput ?? {})
    if (!parsed.success) {
      const messages = parsed.error.issues.map(issue => `${issue.path.join('.') || 'input'}: ${issue.message}`)
      throw new RpcFailure(400, messages, { errorCode: 'validation_failed' })
    }
    const session = await getAppSession(event)
    const client = clientInfoOf(event)
    const authed = getAuthedClient()
    const env = getEnv()
    const runtime = getRuntime()
    const ctx: OpContext = {
      event,
      env,
      runtime,
      session,
      ...client,
      now: Date.now,
      api: call => authed.request(session, call, { ...client, deviceId: ensureDeviceId(event) }),
      pub: async ({ device, trusted, ...call }) => (await runtime.upstream.request(
        { ...call, ...client, deviceId: device ? ensureDeviceId(event) : undefined },
        { trusted }
      )).body as never,
      deviceId: () => ensureDeviceId(event),
      origin: () => {
        const origin = getRequestHeader(event, 'origin')
        return origin && env.allowedOrigins.includes(origin) ? origin : env.allowedOrigins[0]!
      },
      human: createHumanCheck(env, runtime, client.clientIp),
      beginOAuth: async (flow: OAuthFlowData) => {
        await (await getOAuthFlow(event)).update(flow)
      }
    }
    const data = await (handlers[name as keyof typeof handlers] as AnyHandler)(ctx, parsed.data)
    return { ok: true, data: data ?? null }
  } catch (error) {
    if (error instanceof RpcFailure) {
      if (error.status >= 500) logServer('warn', 'rpc', `${name} answered ${error.status}`, { op: name, status: error.status, errorCode: error.errorCode, ...(error.requestId ? { requestId: error.requestId } : {}) })
      return failureEnvelope(error)
    }
    console.error(`[rpc] ${name} failed: ${error instanceof Error ? error.name : 'unknown error'}`)
    logServer('error', 'rpc', `${name} failed`, { error, op: name })
    return failureEnvelope(new RpcFailure(500, 'Something went wrong on the server.', { errorCode: 'internal_error' }))
  }
}
