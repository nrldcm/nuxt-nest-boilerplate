import type { OpInput, OpName, OpOutput, RpcEnvelope } from '#shared/rpc/contract'
import type { PublicJwk } from '#shared/crypto/jwe'

interface ServerRpc {
  run: (op: string, input: unknown) => Promise<RpcEnvelope>
  publicKey: () => Promise<PublicJwk & { kid: string }>
}

let transport: RpcTransport | undefined

export function useRpc() {
  const nuxtApp = useNuxtApp()
  const event = import.meta.server ? useRequestEvent() : undefined
  const connection = useConnection()
  const serverKey = useState<(PublicJwk & { kid: string }) | null>('rpc-server-key', () => null)

  async function ensureKey(): Promise<void> {
    if (!import.meta.server || serverKey.value) return
    const server = (event?.context as { rpc?: ServerRpc } | undefined)?.rpc
    if (server) serverKey.value = await server.publicKey()
  }

  async function call<K extends OpName>(op: K, input?: OpInput<K>, retried = false): Promise<OpOutput<K>> {
    try {
      if (import.meta.server) {
        await ensureKey()
        const server = (event?.context as { rpc?: ServerRpc } | undefined)?.rpc
        if (!server) throw new RpcError(500, 'The RPC context is unavailable.', { errorCode: 'internal_error' })
        const envelope = await server.run(op, input)
        if (!envelope.ok) throw errorFromEnvelope(envelope)
        return (envelope.data ?? undefined) as OpOutput<K>
      }
      transport ??= createRpcTransport({ serverKey: serverKey.value ?? undefined })
      const result = (await transport.call(op, input ?? {})) as OpOutput<K>
      if (connection.lost.value) connection.lost.value = false
      return result
    } catch (error) {
      if (isConnectionError(error)) connection.lost.value = true
      if (import.meta.client && !retried && isStepUpRequired(error) && op !== 'auth.stepUpStart') {
        await nuxtApp.runWithContext(() => useStepUp().request('sensitive', op))
        return call(op, input, true)
      }
      // Development only: the real error for developers, once per failure, never the input.
      if (import.meta.dev) console.warn(`[rpc] ${op} failed`, devErrorLog(op, error))
      if (isMaintenance(error)) {
        nuxtApp.runWithContext(() => {
          useState('maintenance-blocked', () => false).value = true
        })
      }
      if (import.meta.client && op !== 'auth.login' && isSessionError(error)) {
        await nuxtApp.runWithContext(() => {
          useState<unknown>('me').value = null
          // Not useRoute(): this also runs inside route middleware (auth.global.ts loads the session), where Nuxt warns.
          const route = useRouter().currentRoute.value
          if (route.path !== '/login') {
            return navigateTo({ path: '/login', query: { redirect: route.fullPath, reason: 'expired' } })
          }
        })
      }
      throw error
    }
  }

  return { call }
}

/**
 * Loads one operation for a page or section.
 *
 * - `lazy` (default): on the server the data is still fetched before the page renders (and sent to the browser);
 *   in the browser a click on a link shows the new page at once and the data arrives afterwards.
 * - `keepPrevious` (default): after the input changes (filter, page, sort) the old result stays until the new one
 *   arrives. Turn it off for detail pages, where the old record must never show under a new address.
 * - `loading` is true until the first result (or error) is in; `refreshing` is true while a result is on screen and
 *   a newer one is on its way. Pass them to <DataRegion>.
 */
export function useRpcData<K extends OpName>(
  op: K,
  input: MaybeRefOrGetter<OpInput<K> | undefined> = () => undefined,
  options: { key?: string, enabled?: MaybeRefOrGetter<boolean>, lazy?: boolean, keepPrevious?: boolean } = {}
) {
  const rpc = useRpc()
  const key = computed(() => `${options.key ?? op}:${JSON.stringify(toValue(input) ?? null)}`)
  const keepPrevious = options.keepPrevious ?? true
  /** The key whose result `data` currently holds (only tracked when old results must not show for a new key). */
  const settledKey = shallowRef<string | null>(null)

  const asyncData = useAsyncData<OpOutput<K> | null>(key, async () => {
    if (options.enabled !== undefined && !toValue(options.enabled)) return null
    const requested = key.value
    try {
      const result = await rpc.call(op, toValue(input))
      if (requested === key.value) settledKey.value = requested
      return result
    } catch (error) {
      const info = describeError(error)
      throw createError({
        statusCode: info.status || 500,
        message: info.message,
        data: { messages: info.messages, requestId: info.requestId, errorCode: info.errorCode, details: info.details }
      })
    }
  }, { default: () => null, lazy: options.lazy ?? true })

  if (asyncData.status.value === 'success' || asyncData.data.value != null) settledKey.value = key.value

  const data = keepPrevious
    ? asyncData.data
    : computed<OpOutput<K> | null>({
        get: () => settledKey.value === key.value ? asyncData.data.value : null,
        set: (value) => {
          asyncData.data.value = value
        }
      })
  const loading = computed(() => data.value == null && (asyncData.status.value === 'idle' || asyncData.status.value === 'pending'))
  const refreshing = computed(() => data.value != null && asyncData.status.value === 'pending')

  const api = {
    data,
    pending: asyncData.pending,
    status: asyncData.status,
    error: asyncData.error,
    refresh: asyncData.refresh,
    execute: asyncData.execute,
    clear: asyncData.clear,
    loading,
    refreshing
  }
  // Still awaitable: on the server the page waits for its data, in the browser a lazy load resolves at once.
  return Object.assign(asyncData.then(() => api), api)
}
