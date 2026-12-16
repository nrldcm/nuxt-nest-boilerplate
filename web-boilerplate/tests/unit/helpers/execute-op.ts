import type { RpcEnvelope } from '../../../shared/rpc/contract'
import { opSchemas } from '../../../shared/rpc/contract'

export async function executeOpForTest(name: string, rawInput: unknown): Promise<RpcEnvelope> {
  if (!Object.hasOwn(opSchemas, name)) return { ok: false, status: 404, message: 'Unknown operation', errorCode: 'unknown_operation' }
  const parsed = opSchemas[name as keyof typeof opSchemas].safeParse(rawInput ?? {})
  if (!parsed.success) return { ok: false, status: 400, message: parsed.error.issues.map(i => i.message), errorCode: 'validation_failed' }
  return { ok: true, data: null }
}
