import type { RpcCall, RpcEnvelope } from '../../shared/rpc/contract'

const READ_ONLY = /\.(list|get|summary|attributes)$/
const READ_ONLY_EXTRA = new Set([
  'auth.me', 'auth.mfaStatus', 'auth.mfaPending', 'auth.oauthProviders', 'auth.identities', 'auth.securitySettings', 'auth.devices', 'notifications.counts'
])

export function isReadOnly(op: string): boolean {
  return READ_ONLY.test(op) || READ_ONLY_EXTRA.has(op)
}

export interface BatchOptions {
  execute: (op: string, input: unknown) => Promise<RpcEnvelope>
  admit?: (index: number) => boolean
}

function crashed(): RpcEnvelope {
  return { ok: false, status: 500, message: 'Something went wrong on the server.', errorCode: 'internal_error' }
}

function limited(): RpcEnvelope {
  return { ok: false, status: 429, message: 'Too many requests. Slow down.', errorCode: 'rate_limited' }
}

export async function runBatch(calls: RpcCall[], options: BatchOptions): Promise<RpcEnvelope[]> {
  const results: RpcEnvelope[] = new Array(calls.length)

  const run = async (index: number): Promise<void> => {
    const call = calls[index]!
    if (options.admit && !options.admit(index)) {
      results[index] = limited()
      return
    }
    try {
      results[index] = await options.execute(call.op, call.input)
    } catch {
      results[index] = crashed()
    }
  }

  let readers: number[] = []
  const flush = async () => {
    const group = readers
    readers = []
    await Promise.all(group.map(run))
  }

  for (let index = 0; index < calls.length; index++) {
    if (isReadOnly(calls[index]!.op)) {
      readers.push(index)
      continue
    }
    await flush()
    await run(index)
  }
  await flush()
  return results
}
