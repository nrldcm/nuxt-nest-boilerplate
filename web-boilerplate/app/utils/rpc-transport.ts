import {
  KeyRing, encryptJwe, openJwe, randomId, validatePublicJwk, type PublicJwk
} from '#shared/crypto/jwe'
import { RPC_CONTENT_TYPE, RPC_HEADER, RPC_KEY_PATH, RPC_MAX_BATCH, RPC_PATH, type RpcRequestPayload, type RpcResponsePayload } from '#shared/rpc/contract'
import { padJson, unpadJson } from '#shared/rpc/padding'
import { RpcError, errorFromEnvelope } from './rpc-error'

export interface TransportOptions {
  fetch?: typeof fetch
  serverKey?: PublicJwk & { kid: string }
  rotationSeconds?: number
  now?: () => number
  batchWindowMs?: number
  maxBatch?: number
}

export interface RpcTransport {
  call: (op: string, input: unknown) => Promise<unknown>
}

interface Pending {
  op: string
  input: unknown
  resolve: (value: unknown) => void
  reject: (error: RpcError) => void
}

interface StalePayload {
  errorCode?: string
  key?: unknown
}

export function createRpcTransport(options: TransportOptions = {}): RpcTransport {
  const doFetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init))
  const ring = new KeyRing(options.rotationSeconds ?? 300, 60, options.now)
  let serverKey = options.serverKey

  async function loadServerKey(): Promise<PublicJwk & { kid: string }> {
    const response = await doFetch(RPC_KEY_PATH, { credentials: 'same-origin', cache: 'no-store' })
    if (!response.ok) throw new RpcError(502, 'Could not reach the server.', { errorCode: 'transport_failed' })
    const key = validatePublicJwk(((await response.json()) as { key: unknown }).key)
    if (!key.kid) throw new RpcError(502, 'Invalid server key.', { errorCode: 'transport_failed' })
    return key as PublicJwk & { kid: string }
  }

  const windowMs = options.batchWindowMs ?? 10
  const maxBatch = Math.min(options.maxBatch ?? RPC_MAX_BATCH, RPC_MAX_BATCH)
  let queue: Pending[] = []
  let timer: ReturnType<typeof setTimeout> | undefined

  function settleAll(batch: Pending[], error: RpcError) {
    for (const pending of batch) pending.reject(error)
  }

  async function send(batch: Pending[], canRetry: boolean): Promise<void> {
    let rid: string
    let body: string
    let browserKey: Awaited<ReturnType<typeof ring.getCurrent>>
    try {
      browserKey = await ring.getCurrent()
      serverKey ??= await loadServerKey()
      rid = randomId(16)
      const payload: RpcRequestPayload = {
        calls: batch.map(({ op, input }) => ({ op, input })),
        rk: browserKey.publicJwk as RpcRequestPayload['rk']
      }
      body = await encryptJwe(padJson({ ...payload }), serverKey, { kid: serverKey.kid, rid, cty: 'json' })
    } catch (error) {
      settleAll(batch, error instanceof RpcError ? error : new RpcError(502, 'Could not prepare the request.', { errorCode: 'transport_failed' }))
      return
    }

    let response: Response
    let text: string
    try {
      response = await doFetch(RPC_PATH, {
        method: 'POST',
        headers: { 'content-type': RPC_CONTENT_TYPE, [RPC_HEADER]: '1' },
        body,
        credentials: 'same-origin',
        cache: 'no-store'
      })
      text = await response.text()
    } catch {
      settleAll(batch, new RpcError(0, 'Network error. Check your connection and try again.', { errorCode: 'network' }))
      return
    }

    if ((response.headers.get('content-type') ?? '').startsWith(RPC_CONTENT_TYPE)) {
      let results: RpcResponsePayload['results']
      try {
        const opened = await openJwe(text.trim(), { resolveKey: kid => ring.resolve(kid), expectedRid: rid })
        results = unpadJson<RpcResponsePayload>(opened.plaintext).results
        if (!Array.isArray(results) || results.length !== batch.length) throw new Error('shape')
      } catch {
        settleAll(batch, new RpcError(502, 'The server response could not be verified.', { errorCode: 'transport_failed' }))
        return
      }
      batch.forEach((pending, index) => {
        const envelope = results[index]!
        if (envelope.ok) pending.resolve(envelope.data ?? undefined)
        else pending.reject(errorFromEnvelope(envelope))
      })
      return
    }

    let payload: StalePayload
    try {
      payload = JSON.parse(text) as StalePayload
    } catch {
      payload = {}
    }
    if (payload.errorCode === 'rpc_key_stale' && canRetry) {
      try {
        const key = validatePublicJwk(payload.key)
        serverKey = key.kid ? key as PublicJwk & { kid: string } : await loadServerKey()
      } catch {
        try {
          serverKey = await loadServerKey()
        } catch (error) {
          settleAll(batch, error instanceof RpcError ? error : new RpcError(502, 'Could not reach the server.', { errorCode: 'transport_failed' }))
          return
        }
      }
      return send(batch, false)
    }
    settleAll(batch, new RpcError(response.status, response.status === 429 ? 'Too many requests. Slow down.' : 'The request was rejected.', {
      errorCode: payload.errorCode ?? 'transport_failed'
    }))
  }

  function flush() {
    if (timer !== undefined) clearTimeout(timer)
    timer = undefined
    const batch = queue.slice(0, maxBatch)
    queue = queue.slice(maxBatch)
    if (queue.length > 0) schedule()
    if (batch.length > 0) void send(batch, true)
  }

  function schedule() {
    if (timer !== undefined) return
    timer = setTimeout(flush, windowMs)
  }

  return {
    call: (op, input) => new Promise((resolve, reject) => {
      queue.push({ op, input, resolve, reject })
      if (queue.length >= maxBatch) flush()
      else schedule()
    })
  }
}
