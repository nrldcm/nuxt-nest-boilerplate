import {
  JweError, type KeyRing, encryptJwe, parseJwe, openJwe, validatePublicJwk, type PublicJwk
} from '../../shared/crypto/jwe'
import { RPC_MAX_BATCH, type RpcCall, type RpcEnvelope, type RpcRequestPayload, type RpcResponsePayload } from '../../shared/rpc/contract'
import { padJson, unpadJson } from '../../shared/rpc/padding'
import type { ReplayGuard } from '../utils/request-guard'

export class TransportError extends Error {
  code: 'stale_key' | 'bad_request' | 'replay'

  constructor(code: 'stale_key' | 'bad_request' | 'replay') {
    super(code)
    this.name = 'TransportError'
    this.code = code
  }
}

export interface OpenedRequest {
  rid: string
  calls: RpcCall[]
  rk: PublicJwk & { kid: string }
}

const RID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/

export async function openRequest(compact: string, ring: KeyRing, replay: ReplayGuard, now?: number): Promise<OpenedRequest> {
  let kid: string | undefined
  let rid: string | undefined
  try {
    const parsed = parseJwe(compact)
    kid = parsed.header.kid
    rid = parsed.header.rid
  } catch {
    throw new TransportError('bad_request')
  }
  if (typeof rid !== 'string' || !RID_PATTERN.test(rid)) throw new TransportError('bad_request')
  if (typeof kid !== 'string' || !ring.resolve(kid)) throw new TransportError('stale_key')

  let plaintext: string
  try {
    plaintext = (await openJwe(compact, { resolveKey: k => ring.resolve(k), expectedRid: rid, now })).plaintext
  } catch (error) {
    if (error instanceof JweError && error.code === 'unknown_kid') throw new TransportError('stale_key')
    throw new TransportError('bad_request')
  }
  if (!replay.check(rid)) throw new TransportError('replay')

  let payload: RpcRequestPayload
  try {
    payload = unpadJson<RpcRequestPayload>(plaintext)
    const rk = validatePublicJwk(payload.rk)
    const { calls } = payload
    if (!rk.kid || !Array.isArray(calls) || calls.length === 0 || calls.length > RPC_MAX_BATCH) throw new Error('shape')
    const clean = calls.map((call) => {
      if (typeof call !== 'object' || call === null || typeof call.op !== 'string') throw new Error('shape')
      return { op: call.op, input: call.input }
    })
    return { rid, calls: clean, rk: rk as PublicJwk & { kid: string } }
  } catch {
    throw new TransportError('bad_request')
  }
}

export function sealResponse(results: RpcEnvelope[], opened: Pick<OpenedRequest, 'rid' | 'rk'>): Promise<string> {
  const payload: RpcResponsePayload = { results }
  return encryptJwe(padJson({ ...payload }), opened.rk, { kid: opened.rk.kid, rid: opened.rid })
}
