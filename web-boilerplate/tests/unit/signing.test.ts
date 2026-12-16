import { createHash, createHmac } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { KeyRing, base64urlEncode } from '../../shared/crypto/jwe'
import { canonicalString, createRequestSigner, decodeSigningKey, sha256Hex } from '../../server/utils/signing'
import { createUpstream } from '../../server/utils/upstream'
import { createFakeApi } from './helpers/fake-api'

const SECRET = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8'
const NONCE = 'AAECAwQFBgcICQoLDA0ODw'
const NOW = 1_700_000_000_000
const encoder = new TextEncoder()

const VECTOR_1 = [
  'v1',
  'POST',
  '/api/v1/users?page=2',
  '1700000000',
  NONCE,
  'req-0123456789',
  'eyJrdHkiOiJFQyJ9',
  '7f777fc16f227ee680879e727d3570771de182ef1de65af190f52b4dc878e6ed'
].join('\n')

const VECTOR_2 = [
  'v1',
  'GET',
  '/api/v1/auth/me',
  '1700000000',
  NONCE,
  '',
  '',
  'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
].join('\n')

function signer(nonce: () => string = () => NONCE) {
  return createRequestSigner({ keyId: 'k1', key: decodeSigningKey(SECRET), now: () => NOW, nonce })
}

describe('request signing', () => {
  it('decodes the secret to its 32 raw bytes', () => {
    expect(Array.from(decodeSigningKey(SECRET))).toEqual(Array.from({ length: 32 }, (_, i) => i))
  })

  it('builds the canonical string of vector 1 (body, request id, response key)', async () => {
    const body = encoder.encode('{"email":"a@example.com"}')
    expect(body.length).toBe(25)
    const hash = await sha256Hex(body)
    expect(canonicalString({
      method: 'post',
      target: '/api/v1/users?page=2',
      timestamp: '1700000000',
      nonce: NONCE,
      requestId: 'req-0123456789',
      responseKey: 'eyJrdHkiOiJFQyJ9',
      bodyHash: hash
    })).toBe(VECTOR_1)
  })

  it('builds the canonical string of vector 2 (no body, no request id, no response key)', async () => {
    expect(canonicalString({
      method: 'GET',
      target: '/api/v1/auth/me',
      timestamp: '1700000000',
      nonce: NONCE,
      bodyHash: await sha256Hex(new Uint8Array(0))
    })).toBe(VECTOR_2)
  })

  it('reproduces the signature of vector 1', async () => {
    const headers = await signer().sign({
      method: 'POST',
      target: '/api/v1/users?page=2',
      requestId: 'req-0123456789',
      responseKey: 'eyJrdHkiOiJFQyJ9',
      body: encoder.encode('{"email":"a@example.com"}')
    })
    expect(headers).toEqual({
      'x-signature-key-id': 'k1',
      'x-signature-timestamp': '1700000000',
      'x-signature-nonce': NONCE,
      'x-signature': 'oTIXmAUOTs3e_kXRycaImJcro9WQ1Xb8wM6FYGKlG9E'
    })
  })

  it('reproduces the signature of vector 2', async () => {
    const headers = await signer().sign({ method: 'GET', target: '/api/v1/auth/me' })
    expect(headers['x-signature']).toBe('5eQxZDEuome1yxiDJmxX471f6WRQrbHMrzA4gNH1l18')
  })

  it('uses a fresh 16-byte nonce by default and the current time', async () => {
    const plain = createRequestSigner({ keyId: 'k1', key: decodeSigningKey(SECRET) })
    const a = await plain.sign({ method: 'GET', target: '/x' })
    const b = await plain.sign({ method: 'GET', target: '/x' })
    expect(a['x-signature-nonce']).toMatch(/^[A-Za-z0-9_-]{22}$/)
    expect(a['x-signature-nonce']).not.toBe(b['x-signature-nonce'])
    expect(Math.abs(Number(a['x-signature-timestamp']) - Date.now() / 1000)).toBeLessThan(5)
  })
})

describe('upstream signing', () => {
  function setup(withSigner = true) {
    const api = createFakeApi(() => ({ body: { ok: true } }))
    const keys = new KeyRing(300, 60)
    const upstream = createUpstream({
      baseUrl: 'http://api.test',
      mode: 'required',
      keys,
      timeoutMs: 1000,
      fetch: api.fetch,
      signer: withSigner ? signer(() => base64urlEncode(globalThis.crypto.getRandomValues(new Uint8Array(16)))) : undefined
    })
    return { api, upstream }
  }

  function expected(request: { method: string, url: string, headers: Record<string, string>, rawBody?: Uint8Array }) {
    const target = request.url.replace('http://api.test', '')
    const hash = createHash('sha256').update(request.rawBody ?? new Uint8Array(0)).digest('hex')
    const canonical = [
      'v1',
      request.method,
      target,
      request.headers['x-signature-timestamp'],
      request.headers['x-signature-nonce'],
      request.headers['x-request-id'] ?? '',
      request.headers['x-response-key'] ?? '',
      hash
    ].join('\n')
    return createHmac('sha256', Buffer.from(SECRET, 'base64url')).update(canonical, 'utf8').digest('base64url')
  }

  it('signs the exact target, request id, response key and body bytes that are sent', async () => {
    const { api, upstream } = setup()
    await upstream.request({
      method: 'POST',
      path: '/api/v1/users',
      query: { page: 2, search: 'a b&c', empty: '' },
      body: { name: 'Zoë ☃ "quoted"', nested: { b: 1, a: [1, 2] } }
    })
    const sent = api.requests[0]!
    expect(sent.url).toBe('http://api.test/api/v1/users?page=2&search=a+b%26c')
    expect(sent.headers['x-signature-key-id']).toBe('k1')
    expect(sent.headers['x-signature']).toBe(expected(sent))
    expect(sent.headers['x-request-id']).toBeTruthy()
    expect(sent.headers['x-response-key']).toBeTruthy()
  })

  it('hashes the bytes on the wire, not a re-serialisation', async () => {
    const { api, upstream } = setup()
    await upstream.request({ method: 'PUT', path: '/api/v1/roles/x', body: { z: 1, a: 'é', list: [3, 2, 1] } })
    const sent = api.requests[0]!
    expect(new TextDecoder().decode(sent.rawBody)).toBe('{"z":1,"a":"é","list":[3,2,1]}')
    expect(sent.rawBody!.length).toBe(encoder.encode('{"z":1,"a":"é","list":[3,2,1]}').length)
    expect(sent.headers['x-signature']).toBe(expected(sent))
  })

  it('signs bodiless requests with the hash of the empty string', async () => {
    const { api, upstream } = setup()
    await upstream.request({ method: 'GET', path: '/api/v1/users' })
    const sent = api.requests[0]!
    expect(sent.rawBody).toBeUndefined()
    expect(sent.headers['x-signature']).toBe(expected(sent))
  })

  it('uses a new nonce for every request', async () => {
    const { api, upstream } = setup()
    await upstream.request({ method: 'GET', path: '/api/v1/users' })
    await upstream.request({ method: 'GET', path: '/api/v1/users' })
    const nonces = api.requests.map(r => r.headers['x-signature-nonce'])
    expect(new Set(nonces).size).toBe(2)
  })

  it('sends no signature headers when no signer is configured', async () => {
    const { api, upstream } = setup(false)
    await upstream.request({ method: 'GET', path: '/api/v1/users' })
    expect(Object.keys(api.requests[0]!.headers).filter(h => h.startsWith('x-signature'))).toEqual([])
  })

  it('binds the response key: swapping it changes the signature', async () => {
    const { api, upstream } = setup()
    await upstream.request({ method: 'GET', path: '/api/v1/users' })
    const sent = api.requests[0]!
    const tampered = { ...sent, headers: { ...sent.headers, 'x-response-key': 'eyJrdHkiOiJFQyJ9' } }
    expect(expected(tampered)).not.toBe(sent.headers['x-signature'])
  })
})
