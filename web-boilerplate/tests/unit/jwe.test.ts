import { describe, expect, it } from 'vitest'
import {
  JweError, KeyRing, base64urlDecode, base64urlEncode, concatKdf, encodeKeyHeader, encryptJwe, generateKeyPair, openJwe, parseJwe, validatePublicJwk
} from '../../shared/crypto/jwe'

const subtle = globalThis.crypto.subtle
const encoder = new TextEncoder()

const alice = {
  kty: 'EC', crv: 'P-256',
  x: 'gI0GAILBdu7T53akrFmMyGcsF3n5dO7MmwNBHKW5SV0',
  y: 'SLW_xSffzlPWrHEVI30DHM_4egVwt3NQqeUD7nMFpps',
  d: '0_NxaRPUMQoAJt50Gz8YiTr8gRTwyEaCumd-MToTmIo'
}
const bob = {
  kty: 'EC', crv: 'P-256',
  x: 'weNJy2HscCSM6AEDTDg04biOvhFhyyWvOHQfeF_PxMQ',
  y: 'e8lnCO-AlStT-NJVX-crhB7QRYhiix03illJOVAOyck',
  d: 'VEmDZpDXXK8p8N0Cndsxs924q6nS1RXFASRl6BfUqdw'
}

async function sealedTo(recipient: Awaited<ReturnType<typeof generateKeyPair>>, rid = 'rid-0001', plaintext = '{"hello":"world"}') {
  return encryptJwe(plaintext, recipient.publicJwk, { kid: recipient.kid, rid })
}

function swap(compact: string, index: number, mutate: (part: string) => string) {
  const parts = compact.split('.')
  parts[index] = mutate(parts[index]!)
  return parts.join('.')
}

describe('RFC 7518 Appendix C (ECDH-ES)', () => {
  it('derives the documented shared secret and content key', async () => {
    const privateKey = await subtle.importKey('jwk', alice, { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits'])
    const publicKey = await subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', x: bob.x, y: bob.y }, { name: 'ECDH', namedCurve: 'P-256' }, true, [])
    const z = new Uint8Array(await subtle.deriveBits({ name: 'ECDH', public: publicKey }, privateKey, 256))
    expect(Array.from(z)).toEqual([
      158, 86, 217, 29, 129, 113, 53, 211, 114, 131, 66, 131, 191, 132, 38, 156,
      251, 49, 110, 163, 218, 128, 106, 72, 246, 218, 167, 121, 140, 254, 144, 196
    ])

    const key = await concatKdf(z, {
      algorithmId: 'A128GCM',
      keyBits: 128,
      partyUInfo: encoder.encode('Alice'),
      partyVInfo: encoder.encode('Bob')
    })
    expect(Array.from(key)).toEqual([86, 170, 141, 234, 248, 35, 109, 32, 92, 34, 40, 205, 113, 167, 16, 26])
    expect(base64urlEncode(key)).toBe('VqqN6vgjbSBcIijNcacQGg')
  })

  it('agrees from both sides', async () => {
    const aPriv = await subtle.importKey('jwk', alice, { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits'])
    const bPriv = await subtle.importKey('jwk', bob, { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits'])
    const aPub = await subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', x: alice.x, y: alice.y }, { name: 'ECDH', namedCurve: 'P-256' }, true, [])
    const bPub = await subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', x: bob.x, y: bob.y }, { name: 'ECDH', namedCurve: 'P-256' }, true, [])
    const left = new Uint8Array(await subtle.deriveBits({ name: 'ECDH', public: bPub }, aPriv, 256))
    const right = new Uint8Array(await subtle.deriveBits({ name: 'ECDH', public: aPub }, bPriv, 256))
    expect(left).toEqual(right)
  })
})

describe('compact JWE', () => {
  it('round-trips and shapes the protected header as the API contract requires', async () => {
    const recipient = await generateKeyPair()
    const compact = await sealedTo(recipient)
    const parts = compact.split('.')
    expect(parts).toHaveLength(5)
    expect(parts[1]).toBe('')

    const { header } = parseJwe(compact)
    expect(header.alg).toBe('ECDH-ES')
    expect(header.enc).toBe('A256GCM')
    expect(header.kid).toBe(recipient.kid)
    expect(header.rid).toBe('rid-0001')
    expect(header.cty).toBe('json')
    expect(header.epk).toMatchObject({ kty: 'EC', crv: 'P-256' })
    expect(Math.abs(header.iat! - Date.now() / 1000)).toBeLessThan(5)
    expect(base64urlDecode(parts[2]!)).toHaveLength(12)
    expect(base64urlDecode(parts[4]!)).toHaveLength(16)

    const opened = await openJwe(compact, { resolveKey: kid => kid === recipient.kid ? recipient.privateKey : undefined, expectedRid: 'rid-0001' })
    expect(opened.plaintext).toBe('{"hello":"world"}')
  })

  it('uses a fresh ephemeral key and IV for every message', async () => {
    const recipient = await generateKeyPair()
    const a = parseJwe(await sealedTo(recipient))
    const b = parseJwe(await sealedTo(recipient))
    expect(a.header.epk.x).not.toBe(b.header.epk.x)
    expect(base64urlEncode(a.iv)).not.toBe(base64urlEncode(b.iv))
  })

  it('encrypts unicode and large payloads', async () => {
    const recipient = await generateKeyPair()
    const text = JSON.stringify({ name: 'Zoë 日本語 🙂', blob: 'x'.repeat(200_000) })
    const compact = await sealedTo(recipient, 'rid-0002', text)
    const opened = await openJwe(compact, { resolveKey: () => recipient.privateKey, expectedRid: 'rid-0002' })
    expect(opened.plaintext).toBe(text)
  })

  describe('rejects', () => {
    const resolve = (pair: Awaited<ReturnType<typeof generateKeyPair>>) => (kid: string) => kid === pair.kid ? pair.privateKey : undefined

    it('a tampered ciphertext, tag, IV or protected header', async () => {
      const recipient = await generateKeyPair()
      const compact = await sealedTo(recipient)
      const flip = (part: string) => `${part[0] === 'A' ? 'B' : 'A'}${part.slice(1)}`
      for (const index of [2, 3, 4]) {
        await expect(openJwe(swap(compact, index, flip), { resolveKey: resolve(recipient), expectedRid: 'rid-0001' })).rejects.toMatchObject({ code: 'decrypt_failed' })
      }
      const header = JSON.parse(new TextDecoder().decode(base64urlDecode(compact.split('.')[0]!)))
      header.cty = 'text'
      const forged = swap(compact, 0, () => base64urlEncode(encoder.encode(JSON.stringify(header))))
      await expect(openJwe(forged, { resolveKey: resolve(recipient), expectedRid: 'rid-0001' })).rejects.toMatchObject({ code: 'decrypt_failed' })
    })

    it('a different recipient key', async () => {
      const recipient = await generateKeyPair()
      const other = await generateKeyPair()
      const compact = await sealedTo(recipient)
      await expect(openJwe(compact, { resolveKey: () => other.privateKey, expectedRid: 'rid-0001' })).rejects.toMatchObject({ code: 'decrypt_failed' })
    })

    it('an unknown kid', async () => {
      const recipient = await generateKeyPair()
      const compact = await sealedTo(recipient)
      await expect(openJwe(compact, { resolveKey: () => undefined, expectedRid: 'rid-0001' })).rejects.toMatchObject({ code: 'unknown_kid' })
    })

    it('a request id mismatch', async () => {
      const recipient = await generateKeyPair()
      const compact = await sealedTo(recipient)
      await expect(openJwe(compact, { resolveKey: resolve(recipient), expectedRid: 'other-rid' })).rejects.toMatchObject({ code: 'rid_mismatch' })
    })

    it('an iat outside the window', async () => {
      const recipient = await generateKeyPair()
      const old = await encryptJwe('{}', recipient.publicJwk, { kid: recipient.kid, rid: 'rid-0001', iat: Math.floor(Date.now() / 1000) - 600 })
      await expect(openJwe(old, { resolveKey: resolve(recipient), expectedRid: 'rid-0001' })).rejects.toMatchObject({ code: 'stale' })
      const future = await encryptJwe('{}', recipient.publicJwk, { kid: recipient.kid, rid: 'rid-0001', iat: Math.floor(Date.now() / 1000) + 600 })
      await expect(openJwe(future, { resolveKey: resolve(recipient), expectedRid: 'rid-0001' })).rejects.toMatchObject({ code: 'stale' })
      await expect(openJwe(old, { resolveKey: resolve(recipient), expectedRid: 'rid-0001', now: (Date.now() - 600_000) })).resolves.toBeTruthy()
    })

    it('a wrong alg or enc', async () => {
      const recipient = await generateKeyPair()
      const compact = await sealedTo(recipient)
      const header = JSON.parse(new TextDecoder().decode(base64urlDecode(compact.split('.')[0]!)))
      for (const patch of [{ alg: 'dir' }, { enc: 'A128GCM' }]) {
        const forged = swap(compact, 0, () => base64urlEncode(encoder.encode(JSON.stringify({ ...header, ...patch }))))
        expect(() => parseJwe(forged)).toThrow(JweError)
      }
    })

    it('malformed compact serializations', () => {
      for (const text of ['', 'a.b.c', 'a.b.c.d.e.f', 'a.x.c.d.e', '!!!.!!!..!!!.!!!']) {
        expect(() => parseJwe(text)).toThrow(JweError)
      }
    })
  })
})

describe('public JWK validation', () => {
  const good = { kty: 'EC', crv: 'P-256', x: bob.x, y: bob.y, kid: 'abcdefgh12345678' }

  it('accepts a public P-256 key', () => {
    expect(validatePublicJwk(good)).toEqual(good)
  })

  it('rejects private parts, other curves and malformed input', () => {
    expect(() => validatePublicJwk({ ...good, d: bob.d })).toThrow(JweError)
    expect(() => validatePublicJwk({ ...good, crv: 'P-384' })).toThrow(JweError)
    expect(() => validatePublicJwk({ ...good, kty: 'RSA' })).toThrow(JweError)
    expect(() => validatePublicJwk({ ...good, x: 'short' })).toThrow(JweError)
    expect(() => validatePublicJwk({ ...good, kid: 'a b' })).toThrow(JweError)
    expect(() => validatePublicJwk(null)).toThrow(JweError)
  })

  it('refuses to encrypt to a point that is not on the curve', async () => {
    const offCurve = { kty: 'EC' as const, crv: 'P-256' as const, x: bob.x, y: alice.y }
    await expect(encryptJwe('{}', offCurve, { kid: 'abcdefgh12345678' })).rejects.toMatchObject({ code: 'invalid_key' })
  })
})

describe('X-Response-Key header', () => {
  it('is base64url JSON of the public key with its kid', async () => {
    const pair = await generateKeyPair()
    const header = encodeKeyHeader(pair.publicJwk)
    expect(header).toMatch(/^[A-Za-z0-9_-]+$/)
    expect(header.length).toBeLessThanOrEqual(1024)
    const jwk = JSON.parse(new TextDecoder().decode(base64urlDecode(header)))
    expect(jwk).toEqual({ kty: 'EC', crv: 'P-256', x: pair.publicJwk.x, y: pair.publicJwk.y, kid: pair.kid })
    expect(jwk.kid).toMatch(/^[A-Za-z0-9_-]{8,64}$/)
    expect(jwk.d).toBeUndefined()
  })

  it('generates non-extractable private keys', async () => {
    const pair = await generateKeyPair()
    expect(pair.privateKey.extractable).toBe(false)
    await expect(subtle.exportKey('jwk', pair.privateKey)).rejects.toThrow()
  })
})

describe('KeyRing', () => {
  it('rotates after the interval and keeps the previous key for the grace period', async () => {
    let now = 1_000_000
    const ring = new KeyRing(300, 60, () => now)
    const first = await ring.getCurrent()
    expect(await ring.getCurrent()).toBe(first)

    now += 299_000
    expect((await ring.getCurrent()).kid).toBe(first.kid)

    now += 2_000
    const second = await ring.getCurrent()
    expect(second.kid).not.toBe(first.kid)
    expect(ring.resolve(second.kid)).toBe(second.privateKey)
    expect(ring.resolve(first.kid)).toBe(first.privateKey)

    now += 59_000
    expect(ring.resolve(first.kid)).toBe(first.privateKey)
    now += 2_000
    expect(ring.resolve(first.kid)).toBeUndefined()
    expect(ring.resolve('nope')).toBeUndefined()
  })

  it('creates one key when called concurrently', async () => {
    const ring = new KeyRing(300, 60)
    const [a, b, c] = await Promise.all([ring.getCurrent(), ring.getCurrent(), ring.getCurrent()])
    expect(a.kid).toBe(b.kid)
    expect(b.kid).toBe(c.kid)
  })
})

describe('protected header members', () => {
  async function withHeader(patch: Record<string, unknown>) {
    const recipient = await generateKeyPair()
    const compact = await sealedTo(recipient)
    const header = JSON.parse(new TextDecoder().decode(base64urlDecode(compact.split('.')[0]!)))
    return swap(compact, 0, () => base64urlEncode(encoder.encode(JSON.stringify({ ...header, ...patch }))))
  }

  it('rejects zip, crit and any member outside the contract', async () => {
    for (const patch of [{ zip: 'DEF' }, { crit: ['exp'] }, { crit: [] }, { apu: 'QWxpY2U' }, { jku: 'https://evil.example' }, { typ: 'JWT' }, { extra: 1 }]) {
      const forged = await withHeader(patch)
      expect(() => parseJwe(forged), JSON.stringify(patch)).toThrow(JweError)
    }
  })

  it('names the offending member', async () => {
    const forged = await withHeader({ crit: ['b64'] })
    expect(() => parseJwe(forged)).toThrow(/crit/)
    await expect(openJwe(forged, { resolveKey: () => undefined })).rejects.toMatchObject({ code: 'bad_header' })
  })

  it('accepts exactly the contract members', async () => {
    const recipient = await generateKeyPair()
    const { header } = parseJwe(await sealedTo(recipient))
    expect(Object.keys(header).sort()).toEqual(['alg', 'cty', 'enc', 'epk', 'iat', 'kid', 'rid'])
  })
})

describe('canonical base64url', () => {
  it('round-trips every length', () => {
    for (let length = 0; length < 70; length++) {
      const bytes = globalThis.crypto.getRandomValues(new Uint8Array(length))
      const text = base64urlEncode(bytes)
      expect(text).toMatch(/^[A-Za-z0-9_-]*$/)
      expect(base64urlDecode(text)).toEqual(bytes)
    }
  })

  it('rejects non-canonical trailing bits', () => {
    expect(base64urlDecode('QQ')).toEqual(new Uint8Array([0x41]))
    expect(() => base64urlDecode('QR')).toThrow(JweError)
    expect(base64urlDecode('QUI')).toEqual(new Uint8Array([0x41, 0x42]))
    expect(() => base64urlDecode('QUJ')).toThrow(JweError)
  })

  it('rejects a modified tag with only spare bits changed', async () => {
    const recipient = await generateKeyPair()
    const compact = await sealedTo(recipient)
    const parts = compact.split('.')
    const tag = parts[4]!
    expect(tag).toHaveLength(22)
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
    const last = alphabet.indexOf(tag.at(-1)!)
    const sibling = alphabet[last ^ 1]!
    parts[4] = tag.slice(0, -1) + sibling
    expect(() => parseJwe(parts.join('.'))).toThrow(JweError)
    expect(compact).not.toBe(parts.join('.'))
  })

  it('rejects impossible lengths and bad characters with a JweError', () => {
    for (const text of ['A', 'AAAAA', 'AAAAAAAAA', 'ab=', 'a+b/', 'a b', 'é']) {
      expect(() => base64urlDecode(text), text).toThrow(JweError)
    }
    expect(base64urlDecode('')).toEqual(new Uint8Array())
  })

  it('behaves the same without the native Uint8Array base64 methods', () => {
    const proto = Uint8Array.prototype as unknown as { toBase64?: unknown }
    const ctor = Uint8Array as unknown as { fromBase64?: unknown }
    const saved = { to: proto.toBase64, from: ctor.fromBase64 }
    const samples = Array.from({ length: 40 }, (_, length) => globalThis.crypto.getRandomValues(new Uint8Array(length * 7)))
    const native = samples.map(bytes => base64urlEncode(bytes))
    try {
      proto.toBase64 = undefined
      ctor.fromBase64 = undefined
      samples.forEach((bytes, index) => {
        const text = base64urlEncode(bytes)
        expect(text).toBe(native[index])
        expect(base64urlDecode(text)).toEqual(bytes)
      })
      expect(() => base64urlDecode('QR')).toThrow(JweError)
      expect(() => base64urlDecode('A')).toThrow(JweError)
    } finally {
      proto.toBase64 = saved.to
      ctor.fromBase64 = saved.from
    }
  })

  it('encodes large payloads quickly', async () => {
    const recipient = await generateKeyPair()
    const text = 'x'.repeat(1_000_000)
    const started = performance.now()
    const compact = await sealedTo(recipient, 'rid-0003', text)
    await openJwe(compact, { resolveKey: () => recipient.privateKey, expectedRid: 'rid-0003' })
    expect(performance.now() - started).toBeLessThan(2000)
  })
})

describe('KeyRing expiry on resolve', () => {
  it('stops resolving the current key after its lifetime plus the grace period, without any ensure call', async () => {
    let now = 0
    const ring = new KeyRing(300, 60, () => now)
    const key = await ring.getCurrent()
    now = 300_000
    expect(ring.resolve(key.kid)).toBe(key.privateKey)
    now = 360_000
    expect(ring.resolve(key.kid)).toBe(key.privateKey)
    now = 360_001
    expect(ring.resolve(key.kid)).toBeUndefined()
  })

  it('measures the grace period of the previous key from its nominal expiry', async () => {
    let now = 0
    const ring = new KeyRing(300, 60, () => now)
    const first = await ring.getCurrent()
    now = 1_000_000
    const second = await ring.getCurrent()
    expect(second.kid).not.toBe(first.kid)
    expect(ring.resolve(first.kid)).toBeUndefined()
    expect(ring.resolve(second.kid)).toBe(second.privateKey)
  })
})
