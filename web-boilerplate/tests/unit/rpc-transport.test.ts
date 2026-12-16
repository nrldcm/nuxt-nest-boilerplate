import { describe, expect, it } from 'vitest'
import { KeyRing, encryptJwe, parseJwe } from '../../shared/crypto/jwe'
import { opSchemas, type RpcEnvelope } from '../../shared/rpc/contract'
import { bucketFor, padJson, unpadJson } from '../../shared/rpc/padding'
import { runBatch } from '../../server/rpc/batch'
import { TransportError, openRequest, sealResponse } from '../../server/rpc/transport'
import { ReplayGuard } from '../../server/utils/request-guard'
import { RpcError } from '../../app/utils/rpc-error'
import { createRpcTransport } from '../../app/utils/rpc-transport'

function server(handler: (op: string, input: unknown) => RpcEnvelope = () => ({ ok: true, data: { fine: true } })) {
  const ring = new KeyRing(600, 600)
  const replay = new ReplayGuard()
  const wire: { url: string, body?: string, responseText?: string }[] = []
  const seen: { op: string, input: unknown }[] = []

  const fetchImpl = (async (input: string, init?: RequestInit) => {
    if (input === '/_rpc/key') {
      wire.push({ url: input })
      return Response.json({ key: (await ring.getCurrent()).publicJwk })
    }
    const body = String(init?.body)
    const entry: { url: string, body?: string, responseText?: string } = { url: input, body }
    wire.push(entry)
    expect(init?.method).toBe('POST')
    expect((init?.headers as Record<string, string>)['x-rpc']).toBe('1')
    expect((init?.headers as Record<string, string>)['content-type']).toBe('application/jose')
    try {
      const opened = await openRequest(body, ring, replay)
      seen.push(...opened.calls.map(call => ({ op: call.op, input: call.input })))
      const results = await runBatch(opened.calls, { execute: async (op, callInput) => handler(op, callInput) })
      const sealed = await sealResponse(results, opened)
      entry.responseText = sealed
      return new Response(sealed, { headers: { 'content-type': 'application/jose; charset=utf-8' } })
    } catch (error) {
      if (error instanceof TransportError && error.code === 'stale_key') {
        return Response.json({ errorCode: 'rpc_key_stale', key: (await ring.getCurrent()).publicJwk }, { status: 400 })
      }
      return Response.json({ errorCode: 'bad_request' }, { status: 400 })
    }
  }) as typeof fetch

  return { ring, replay, wire, seen, fetchImpl }
}

describe('browser to BFF transport', () => {
  it('delivers the operation encrypted and returns the decrypted data', async () => {
    const s = server((op, input) => ({ ok: true, data: { op, input } }))
    const transport = createRpcTransport({ fetch: s.fetchImpl })
    const result = await transport.call('users.create', { email: 'secret@example.com', password: 'Sup3r-Secret-Passw0rd!' })

    expect(result).toEqual({ op: 'users.create', input: { email: 'secret@example.com', password: 'Sup3r-Secret-Passw0rd!' } })
    expect(s.seen).toHaveLength(1)

    const request = s.wire.find(w => w.body)!
    for (const secret of ['users.create', 'secret@example.com', 'Sup3r-Secret', 'email', 'password']) {
      expect(request.body).not.toContain(secret)
      expect(request.responseText).not.toContain(secret)
    }
    expect(request.body!.split('.')).toHaveLength(5)
    expect(request.responseText!.split('.')).toHaveLength(5)
  })

  it('binds each response to its request id and encrypts to a fresh browser key per message', async () => {
    const s = server()
    const transport = createRpcTransport({ fetch: s.fetchImpl })
    await transport.call('auth.me', {})
    await transport.call('auth.me', {})
    const calls = s.wire.filter(w => w.body)
    const [a, b] = calls.map(c => ({ request: parseJwe(c.body!).header, response: parseJwe(c.responseText!).header }))
    expect(a!.request.rid).not.toBe(b!.request.rid)
    expect(a!.response.rid).toBe(a!.request.rid)
    expect(b!.response.rid).toBe(b!.request.rid)
    expect(a!.response.kid).toBe(b!.response.kid)
    expect(a!.response.epk.x).not.toBe(b!.response.epk.x)
  })

  it('rotates the browser response key', async () => {
    let now = 0
    const s = server()
    const transport = createRpcTransport({ fetch: s.fetchImpl, rotationSeconds: 300, now: () => now })
    await transport.call('auth.me', {})
    now = 301_000
    await transport.call('auth.me', {})
    const kids = s.wire.filter(w => w.responseText).map(w => parseJwe(w.responseText!).header.kid)
    expect(kids[0]).not.toBe(kids[1])
  })

  it('uses the key delivered with the page without an extra round trip', async () => {
    const s = server()
    const serverKey = (await s.ring.getCurrent()).publicJwk
    const transport = createRpcTransport({ fetch: s.fetchImpl, serverKey })
    await transport.call('auth.me', {})
    expect(s.wire.map(w => w.url)).toEqual(['/_rpc'])
  })

  it('falls back to GET /_rpc/key when no key was delivered', async () => {
    const s = server()
    const transport = createRpcTransport({ fetch: s.fetchImpl })
    await transport.call('auth.me', {})
    expect(s.wire.map(w => w.url)).toEqual(['/_rpc/key', '/_rpc'])
  })

  it('retries once with the current key when the server key rotated away', async () => {
    const s = server()
    const stale = await new KeyRing(600, 600).getCurrent()
    const transport = createRpcTransport({ fetch: s.fetchImpl, serverKey: stale.publicJwk })
    await expect(transport.call('auth.me', {})).resolves.toEqual({ fine: true })
    expect(s.wire.filter(w => w.url === '/_rpc')).toHaveLength(2)
  })

  it('turns error envelopes into RpcError with status, code, request id and messages', async () => {
    const s = server(() => ({ ok: false, status: 400, message: ['email: must be a valid email address'], errorCode: 'validation_failed', requestId: 'req-1' }))
    const transport = createRpcTransport({ fetch: s.fetchImpl })
    const error = await transport.call('users.create', {}).catch(e => e)
    expect(error).toBeInstanceOf(RpcError)
    expect(error).toMatchObject({ status: 400, errorCode: 'validation_failed', requestId: 'req-1', messages: ['email: must be a valid email address'] })
  })

  it('reports rejected requests (CSRF, rate limit) without crashing', async () => {
    const serverKey = (await new KeyRing(600, 600).getCurrent()).publicJwk
    const limited = createRpcTransport({
      serverKey,
      fetch: (async () => Response.json({ errorCode: 'rate_limited' }, { status: 429 })) as typeof fetch
    })
    await expect(limited.call('auth.me', {})).rejects.toMatchObject({ status: 429, errorCode: 'rate_limited' })

    const offline = createRpcTransport({
      serverKey,
      fetch: (async () => {
        throw new TypeError('Failed to fetch')
      }) as typeof fetch
    })
    await expect(offline.call('auth.me', {})).rejects.toMatchObject({ errorCode: 'network' })
  })

  it('refuses a response bound to a different request id', async () => {
    const ring = new KeyRing(600, 600)
    const transport = createRpcTransport({
      serverKey: (await ring.getCurrent()).publicJwk,
      fetch: (async (_url: string, init?: RequestInit) => {
        const opened = await openRequest(String(init?.body), ring, new ReplayGuard())
        const forged = await encryptJwe(JSON.stringify({ results: [{ ok: true, data: 1 }] }), opened.rk, { kid: opened.rk.kid, rid: 'another-request-id' })
        return new Response(forged, { headers: { 'content-type': 'application/jose' } })
      }) as typeof fetch
    })
    await expect(transport.call('auth.me', {})).rejects.toMatchObject({ errorCode: 'transport_failed' })
  })

  it('refuses a plain JSON response where ciphertext is expected', async () => {
    const ring = new KeyRing(600, 600)
    const transport = createRpcTransport({
      serverKey: (await ring.getCurrent()).publicJwk,
      fetch: (async () => Response.json({ ok: true, data: { leaked: true } })) as typeof fetch
    })
    await expect(transport.call('auth.me', {})).rejects.toMatchObject({ errorCode: 'transport_failed' })
  })
})

describe('server side of the transport', () => {
  async function sealed(ring: KeyRing, payload: unknown, header: { rid?: string, iat?: number } = {}) {
    const key = await ring.getCurrent()
    return encryptJwe(JSON.stringify(payload), key.publicJwk, { kid: key.kid, rid: header.rid ?? 'request-id-0001', iat: header.iat })
  }

  const browserKey = async () => {
    const pair = await new KeyRing(300, 60).getCurrent()
    return pair.publicJwk
  }

  it('accepts a well-formed request', async () => {
    const ring = new KeyRing(600, 600)
    const rk = await browserKey()
    const opened = await openRequest(await sealed(ring, { calls: [{ op: 'auth.me', input: { a: 1 } }], rk }), ring, new ReplayGuard())
    expect(opened).toMatchObject({ calls: [{ op: 'auth.me', input: { a: 1 } }], rid: 'request-id-0001' })
  })

  it('rejects a replayed request id', async () => {
    const ring = new KeyRing(600, 600)
    const replay = new ReplayGuard()
    const compact = await sealed(ring, { calls: [{ op: 'auth.me' }], rk: await browserKey() })
    await openRequest(compact, ring, replay)
    await expect(openRequest(compact, ring, replay)).rejects.toMatchObject({ code: 'replay' })
  })

  it('reports an unknown server key as stale', async () => {
    const ring = new KeyRing(600, 600)
    const other = new KeyRing(600, 600)
    await expect(openRequest(await sealed(other, { calls: [{ op: 'x' }], rk: await browserKey() }), ring, new ReplayGuard())).rejects.toMatchObject({ code: 'stale_key' })
  })

  it('rejects stale timestamps, malformed payloads, private keys and missing ids', async () => {
    const ring = new KeyRing(600, 600)
    const rk = await browserKey()
    const old = Math.floor(Date.now() / 1000) - 3600
    await expect(openRequest(await sealed(ring, { calls: [{ op: 'a' }], rk }, { iat: old }), ring, new ReplayGuard())).rejects.toMatchObject({ code: 'bad_request' })
    await expect(openRequest(await sealed(ring, { calls: [{ op: 42 }], rk }), ring, new ReplayGuard())).rejects.toMatchObject({ code: 'bad_request' })
    await expect(openRequest(await sealed(ring, { calls: [{ op: 'a' }], rk: { ...rk, d: 'x' } }), ring, new ReplayGuard())).rejects.toMatchObject({ code: 'bad_request' })
    await expect(openRequest(await sealed(ring, { calls: [{ op: 'a' }], rk: { kty: 'EC', crv: 'P-256', x: rk.x, y: rk.y } }), ring, new ReplayGuard())).rejects.toMatchObject({ code: 'bad_request' })
    await expect(openRequest(await sealed(ring, { calls: [{ op: 'a' }], rk }, { rid: 'short' }), ring, new ReplayGuard())).rejects.toMatchObject({ code: 'bad_request' })
    await expect(openRequest('garbage', ring, new ReplayGuard())).rejects.toMatchObject({ code: 'bad_request' })
    await expect(openRequest(await sealed(ring, { calls: [], rk }), ring, new ReplayGuard())).rejects.toMatchObject({ code: 'bad_request' })
    await expect(openRequest(await sealed(ring, { calls: Array.from({ length: 21 }, () => ({ op: 'auth.me' })), rk }), ring, new ReplayGuard())).rejects.toMatchObject({ code: 'bad_request' })
    await expect(openRequest(await sealed(ring, { op: 'auth.me', rk }), ring, new ReplayGuard())).rejects.toMatchObject({ code: 'bad_request' })
  })
})

describe('operation schemas', () => {
  it('reject unknown fields and normalise ids', () => {
    expect(opSchemas['users.get'].safeParse({ id: '0B1C2D3E-0000-4000-8000-000000000000' })).toMatchObject({ success: true, data: { id: '0b1c2d3e-0000-4000-8000-000000000000' } })
    expect(opSchemas['users.get'].safeParse({ id: 'abc' }).success).toBe(false)
    expect(opSchemas['users.get'].safeParse({ id: '0b1c2d3e-0000-4000-8000-000000000000', extra: 1 }).success).toBe(false)
    expect(opSchemas['auth.me'].safeParse({ path: '/api/metrics' }).success).toBe(false)
  })

  it('bound paging and enumerations', () => {
    expect(opSchemas['users.list'].safeParse({ limit: 1000 }).success).toBe(false)
    expect(opSchemas['users.list'].safeParse({ sort: 'passwordHash' }).success).toBe(false)
    expect(opSchemas['users.list'].safeParse({ page: 2, limit: 20, sort: 'email', order: 'asc' }).success).toBe(true)
  })
})

describe('size padding', () => {
  it('rounds to 1 KiB, 4 KiB, 16 KiB, 64 KiB and then multiples of 64 KiB', () => {
    expect([1, 1024, 1025, 4096, 4097, 16_384, 16_385, 65_536].map(bucketFor)).toEqual([1024, 1024, 4096, 4096, 16_384, 16_384, 65_536, 65_536])
    expect([65_537, 131_072, 131_073, 300_000].map(bucketFor)).toEqual([131_072, 131_072, 196_608, 327_680])
  })

  it('pads to exactly the bucket, with random filler the receiver strips', () => {
    const value = { calls: [{ op: 'users.list', input: { search: 'caf\u00e9 \u2603' } }] }
    const a = padJson(value)
    const b = padJson(value)
    expect(new TextEncoder().encode(a).length).toBe(1024)
    expect(a).not.toBe(b)
    expect(unpadJson(a)).toEqual(value)
    expect(unpadJson(b)).toEqual(value)
  })

  it('handles payloads that straddle a boundary and large ones', () => {
    for (const size of [900, 1000, 1010, 4000, 70_000, 200_000]) {
      const text = padJson({ blob: 'x'.repeat(size) })
      expect(new TextEncoder().encode(text).length).toBe(bucketFor(size + 20))
      expect((unpadJson(text) as { blob: string }).blob).toHaveLength(size)
    }
  })

  it('gives equal request and response ciphertext sizes to different operations in a bucket', async () => {
    const s = server(op => ({ ok: true, data: op === 'auth.me' ? null : { text: 'x'.repeat(300) } }))
    const transport = createRpcTransport({ fetch: s.fetchImpl })
    await transport.call('auth.me', {})
    await transport.call('users.create', { email: 'someone@example.com', password: 'Sup3r-Secret-Passw0rd!', firstName: 'Some', lastName: 'One', roleIds: [] })
    await transport.call('policies.simulate', { userId: '0b1c2d3e-0000-4000-8000-000000000000', action: 'users:read', resource: { a: 'b'.repeat(200) } })
    const sizes = s.wire.filter(w => w.body).map(w => ({ request: w.body!.length, response: w.responseText!.length }))
    expect(sizes).toHaveLength(3)
    expect(new Set(sizes.map(x => x.request)).size).toBe(1)
    expect(new Set(sizes.map(x => x.response)).size).toBe(1)
  })

  it('moves to the next bucket only when the content outgrows it', async () => {
    const s = server((_op, input) => ({ ok: true, data: input }))
    const transport = createRpcTransport({ fetch: s.fetchImpl })
    await transport.call('x', { v: 'a'.repeat(100) })
    await transport.call('x', { v: 'a'.repeat(2000) })
    await transport.call('x', { v: 'a'.repeat(9000) })
    const calls = s.wire.filter(w => w.body)
    expect(calls.map(w => parseJwe(w.body!).ciphertext.length)).toEqual([1024, 4096, 16_384])
    expect(calls.map(w => parseJwe(w.responseText!).ciphertext.length)).toEqual([1024, 4096, 16_384])
  })
})

describe('batching', () => {
  it('sends calls made in the same tick as one encrypted request and maps results back', async () => {
    const s = server((op, input) => ({ ok: true, data: { op, input } }))
    const transport = createRpcTransport({ fetch: s.fetchImpl })
    const [a, b, c] = await Promise.all([
      transport.call('users.list', { page: 1 }),
      transport.call('roles.list', {}),
      transport.call('permissions.list', {})
    ])
    expect(s.wire.filter(w => w.body)).toHaveLength(1)
    expect(s.seen.map(call => call.op)).toEqual(['users.list', 'roles.list', 'permissions.list'])
    expect(a).toEqual({ op: 'users.list', input: { page: 1 } })
    expect(b).toEqual({ op: 'roles.list', input: {} })
    expect(c).toEqual({ op: 'permissions.list', input: {} })
  })

  it('batches calls inside the window and flushes later calls separately', async () => {
    const s = server()
    const transport = createRpcTransport({ fetch: s.fetchImpl, batchWindowMs: 30 })
    const first = transport.call('auth.me', {})
    await new Promise(resolve => setTimeout(resolve, 5))
    const second = transport.call('auth.me', {})
    await Promise.all([first, second])
    expect(s.wire.filter(w => w.body)).toHaveLength(1)
    await transport.call('auth.me', {})
    expect(s.wire.filter(w => w.body)).toHaveLength(2)
  })

  it('caps a batch at the configured size and splits the rest', async () => {
    const s = server((_op, input) => ({ ok: true, data: input }))
    const transport = createRpcTransport({ fetch: s.fetchImpl, maxBatch: 5 })
    const results = await Promise.all(Array.from({ length: 12 }, (_, i) => transport.call('x', { i })))
    expect(results).toEqual(Array.from({ length: 12 }, (_, i) => ({ i })))
    expect(s.wire.filter(w => w.body)).toHaveLength(3)
  })

  it('never exceeds 20 operations per request', async () => {
    const s = server((_op, input) => ({ ok: true, data: input }))
    const transport = createRpcTransport({ fetch: s.fetchImpl, maxBatch: 500 })
    await Promise.all(Array.from({ length: 45 }, (_, i) => transport.call('x', { i })))
    expect(s.wire.filter(w => w.body)).toHaveLength(3)
  })

  it('keeps each operation its own success or error', async () => {
    const s = server((op) => {
      if (op === 'users.get') return { ok: false, status: 404, message: 'not found', errorCode: 'not_found', requestId: 'r-1' }
      if (op === 'users.create') return { ok: false, status: 400, message: ['email: invalid'], errorCode: 'validation_failed' }
      return { ok: true, data: { op } }
    })
    const transport = createRpcTransport({ fetch: s.fetchImpl })
    const settled = await Promise.allSettled([
      transport.call('users.list', {}),
      transport.call('users.get', {}),
      transport.call('users.create', {}),
      transport.call('roles.list', {})
    ])
    expect(s.wire.filter(w => w.body)).toHaveLength(1)
    expect(settled[0]).toMatchObject({ status: 'fulfilled', value: { op: 'users.list' } })
    expect(settled[1]).toMatchObject({ status: 'rejected', reason: { status: 404, errorCode: 'not_found', requestId: 'r-1' } })
    expect(settled[2]).toMatchObject({ status: 'rejected', reason: { status: 400, messages: ['email: invalid'] } })
    expect(settled[3]).toMatchObject({ status: 'fulfilled', value: { op: 'roles.list' } })
  })

  it('rejects every call of a batch on a transport failure, and retries once on a stale key', async () => {
    const s = server()
    const stale = await new KeyRing(600, 600).getCurrent()
    const transport = createRpcTransport({ fetch: s.fetchImpl, serverKey: stale.publicJwk })
    await expect(Promise.all([transport.call('a', {}), transport.call('b', {})])).resolves.toEqual([{ fine: true }, { fine: true }])
    expect(s.wire.filter(w => w.url === '/_rpc')).toHaveLength(2)

    const limited = createRpcTransport({
      serverKey: (await new KeyRing(600, 600).getCurrent()).publicJwk,
      fetch: (async () => Response.json({ errorCode: 'rate_limited' }, { status: 429 })) as typeof fetch
    })
    const settled = await Promise.allSettled([limited.call('a', {}), limited.call('b', {})])
    expect(settled.map(r => r.status)).toEqual(['rejected', 'rejected'])
    expect(settled.every(r => r.status === 'rejected' && (r.reason as RpcError).errorCode === 'rate_limited')).toBe(true)
  })

  it('refuses a response with the wrong number of results', async () => {
    const ring = new KeyRing(600, 600)
    const transport = createRpcTransport({
      serverKey: (await ring.getCurrent()).publicJwk,
      fetch: (async (_url: string, init?: RequestInit) => {
        const opened = await openRequest(String(init?.body), ring, new ReplayGuard())
        return new Response(await sealResponse([{ ok: true, data: 1 }], opened), { headers: { 'content-type': 'application/jose' } })
      }) as typeof fetch
    })
    const settled = await Promise.allSettled([transport.call('a', {}), transport.call('b', {})])
    expect(settled.every(r => r.status === 'rejected' && (r.reason as RpcError).errorCode === 'transport_failed')).toBe(true)
  })
})
