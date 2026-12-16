import { executeOp } from '../rpc/execute'
import { getRuntime } from '../utils/runtime'

export default defineEventHandler((event) => {
  if (event.path.startsWith('/_nuxt/') || event.path.startsWith('/_rpc') || event.path.startsWith('/__nuxt')) return
  event.context.rpc = {
    run: (op: string, input: unknown) => executeOp(event, op, input),
    publicKey: async () => (await getRuntime().rpcKeys.getCurrent()).publicJwk
  }
})
