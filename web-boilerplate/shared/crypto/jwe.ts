export interface PublicJwk {
  kty: 'EC'
  crv: 'P-256'
  x: string
  y: string
  kid?: string
}

export interface JweHeader {
  alg: string
  enc: string
  kid?: string
  epk: PublicJwk
  cty?: string
  rid?: string
  iat?: number
}

export interface EncryptOptions {
  kid: string
  rid?: string
  iat?: number
  cty?: string
}

export interface KeyPair {
  kid: string
  privateKey: CryptoKey
  publicJwk: PublicJwk & { kid: string }
  createdAt: number
}

export class JweError extends Error {
  code: string

  constructor(code: string, message?: string) {
    super(message ?? code)
    this.name = 'JweError'
    this.code = code
  }
}

const ALG = 'ECDH-ES'
const ENC = 'A256GCM'
const HEADER_MEMBERS = new Set(['alg', 'enc', 'kid', 'epk', 'cty', 'rid', 'iat'])
const KID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/
const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true })

function subtle(): SubtleCrypto {
  const s = globalThis.crypto?.subtle
  if (!s) throw new JweError('webcrypto_unavailable', 'WebCrypto is not available in this context')
  return s
}

interface NativeBase64 {
  toBase64?: (options: { alphabet: 'base64url', omitPadding: boolean }) => string
}

interface NativeBase64Static {
  fromBase64?: (text: string, options: { alphabet: 'base64url', lastChunkHandling: 'loose' }) => Uint8Array<ArrayBuffer>
}

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'

function encodeFallback(bytes: Uint8Array): string {
  const parts: string[] = []
  let chunk = ''
  let i = 0
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!
    chunk += ALPHABET[(n >> 18) & 63]! + ALPHABET[(n >> 12) & 63]! + ALPHABET[(n >> 6) & 63]! + ALPHABET[n & 63]!
    if (chunk.length >= 8192) {
      parts.push(chunk)
      chunk = ''
    }
  }
  const rest = bytes.length - i
  if (rest === 1) {
    const n = bytes[i]! << 16
    chunk += ALPHABET[(n >> 18) & 63]! + ALPHABET[(n >> 12) & 63]!
  } else if (rest === 2) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8)
    chunk += ALPHABET[(n >> 18) & 63]! + ALPHABET[(n >> 12) & 63]! + ALPHABET[(n >> 6) & 63]!
  }
  parts.push(chunk)
  return parts.join('')
}

function decodeFallback(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4))
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}

export function base64urlEncode(bytes: Uint8Array): string {
  const native = (bytes as unknown as NativeBase64).toBase64
  if (typeof native === 'function') return native.call(bytes, { alphabet: 'base64url', omitPadding: true })
  return encodeFallback(bytes)
}

export function base64urlDecode(text: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]*$/.test(text) || text.length % 4 === 1) throw new JweError('malformed', 'Invalid base64url')
  const native = (Uint8Array as unknown as NativeBase64Static).fromBase64
  let out: Uint8Array<ArrayBuffer>
  try {
    out = typeof native === 'function'
      ? native.call(Uint8Array, text, { alphabet: 'base64url', lastChunkHandling: 'loose' })
      : decodeFallback(text)
  } catch {
    throw new JweError('malformed', 'Invalid base64url')
  }
  if (base64urlEncode(out) !== text) throw new JweError('malformed', 'Non-canonical base64url')
  return out
}

export function randomId(bytes = 16): string {
  return base64urlEncode(globalThis.crypto.getRandomValues(new Uint8Array(bytes)))
}

function u32(value: number): Uint8Array {
  const out = new Uint8Array(4)
  new DataView(out.buffer).setUint32(0, value)
  return out
}

function lengthPrefixed(data: Uint8Array): Uint8Array {
  const out = new Uint8Array(4 + data.length)
  out.set(u32(data.length))
  out.set(data, 4)
  return out
}

function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

export interface ConcatKdfParams {
  algorithmId: string
  keyBits: number
  partyUInfo?: Uint8Array
  partyVInfo?: Uint8Array
}

export async function concatKdf(z: Uint8Array, params: ConcatKdfParams): Promise<Uint8Array> {
  const otherInfo = concat(
    lengthPrefixed(encoder.encode(params.algorithmId)),
    lengthPrefixed(params.partyUInfo ?? new Uint8Array()),
    lengthPrefixed(params.partyVInfo ?? new Uint8Array()),
    u32(params.keyBits)
  )
  const rounds = Math.ceil(params.keyBits / 256)
  const blocks: Uint8Array[] = []
  for (let counter = 1; counter <= rounds; counter++) {
    blocks.push(new Uint8Array(await subtle().digest('SHA-256', concat(u32(counter), z, otherInfo))))
  }
  return concat(...blocks).slice(0, params.keyBits / 8)
}

function toPublicJwk(jwk: JsonWebKey, kid?: string): PublicJwk {
  return { kty: 'EC', crv: 'P-256', x: jwk.x!, y: jwk.y!, ...(kid ? { kid } : {}) }
}

export function validatePublicJwk(value: unknown): PublicJwk {
  const jwk = value as Record<string, unknown> | null
  if (!jwk || typeof jwk !== 'object' || jwk.kty !== 'EC' || jwk.crv !== 'P-256' || 'd' in jwk) {
    throw new JweError('invalid_key', 'Expected a public P-256 JWK')
  }
  if (typeof jwk.x !== 'string' || typeof jwk.y !== 'string' || jwk.x.length !== 43 || jwk.y.length !== 43) {
    throw new JweError('invalid_key', 'Malformed JWK coordinates')
  }
  if (jwk.kid !== undefined && (typeof jwk.kid !== 'string' || !KID_PATTERN.test(jwk.kid))) {
    throw new JweError('invalid_key', 'Malformed kid')
  }
  return { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y, ...(jwk.kid ? { kid: jwk.kid as string } : {}) }
}

export async function generateKeyPair(now = Date.now()): Promise<KeyPair> {
  const pair = await subtle().generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits'])
  const kid = randomId(12)
  const jwk = await subtle().exportKey('jwk', pair.publicKey)
  return { kid, privateKey: pair.privateKey, publicJwk: { ...toPublicJwk(jwk), kid }, createdAt: now }
}

async function importPublic(jwk: PublicJwk): Promise<CryptoKey> {
  const { x, y } = validatePublicJwk(jwk)
  try {
    return await subtle().importKey('jwk', { kty: 'EC', crv: 'P-256', x, y, ext: true }, { name: 'ECDH', namedCurve: 'P-256' }, true, [])
  } catch {
    throw new JweError('invalid_key', 'The public key is not a valid P-256 point')
  }
}

async function contentKey(privateKey: CryptoKey, peer: PublicJwk): Promise<CryptoKey> {
  const z = new Uint8Array(await subtle().deriveBits({ name: 'ECDH', public: await importPublic(peer) }, privateKey, 256))
  const key = await concatKdf(z, { algorithmId: ENC, keyBits: 256 })
  return subtle().importKey('raw', key as Uint8Array<ArrayBuffer>, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt'])
}

export async function encryptJwe(plaintext: string | Uint8Array, recipient: PublicJwk, options: EncryptOptions): Promise<string> {
  const recipientKey = validatePublicJwk(recipient)
  const ephemeral = await subtle().generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits'])
  const epk = toPublicJwk(await subtle().exportKey('jwk', ephemeral.publicKey))
  const header: JweHeader = {
    alg: ALG,
    enc: ENC,
    kid: options.kid,
    epk,
    cty: options.cty ?? 'json',
    ...(options.rid ? { rid: options.rid } : {}),
    iat: options.iat ?? Math.floor(Date.now() / 1000)
  }
  const protectedPart = base64urlEncode(encoder.encode(JSON.stringify(header)))
  const key = await contentKey(ephemeral.privateKey, recipientKey)
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12))
  const data = typeof plaintext === 'string' ? encoder.encode(plaintext) : plaintext
  const sealed = new Uint8Array(await subtle().encrypt(
    { name: 'AES-GCM', iv, additionalData: encoder.encode(protectedPart), tagLength: 128 },
    key,
    data as Uint8Array<ArrayBuffer>
  ))
  const ciphertext = sealed.subarray(0, sealed.length - 16)
  const tag = sealed.subarray(sealed.length - 16)
  return [protectedPart, '', base64urlEncode(iv), base64urlEncode(ciphertext), base64urlEncode(tag)].join('.')
}

export interface ParsedJwe {
  header: JweHeader
  protectedPart: string
  iv: Uint8Array<ArrayBuffer>
  ciphertext: Uint8Array<ArrayBuffer>
  tag: Uint8Array<ArrayBuffer>
}

export function parseJwe(compact: string): ParsedJwe {
  const parts = compact.split('.')
  if (parts.length !== 5 || parts[1] !== '') throw new JweError('malformed', 'Not a compact JWE')
  const [protectedPart, , iv, ciphertext, tag] = parts as [string, string, string, string, string]
  let header: JweHeader
  try {
    header = JSON.parse(decoder.decode(base64urlDecode(protectedPart))) as JweHeader
  } catch {
    throw new JweError('malformed', 'Invalid protected header')
  }
  if (!header || typeof header !== 'object' || Array.isArray(header)) throw new JweError('malformed', 'Invalid protected header')
  for (const member of Object.keys(header)) {
    if (!HEADER_MEMBERS.has(member)) throw new JweError('bad_header', `Unsupported protected header member "${member}"`)
  }
  if (header.alg !== ALG) throw new JweError('bad_alg', 'Unexpected alg')
  if (header.enc !== ENC) throw new JweError('bad_enc', 'Unexpected enc')
  return { header, protectedPart, iv: base64urlDecode(iv), ciphertext: base64urlDecode(ciphertext), tag: base64urlDecode(tag) }
}

export async function decryptParsed(parsed: ParsedJwe, privateKey: CryptoKey): Promise<Uint8Array> {
  if (parsed.iv.length !== 12 || parsed.tag.length !== 16) throw new JweError('malformed', 'Bad IV or tag length')
  const epk = validatePublicJwk(parsed.header.epk)
  const key = await contentKey(privateKey, epk)
  try {
    return new Uint8Array(await subtle().decrypt(
      { name: 'AES-GCM', iv: parsed.iv, additionalData: encoder.encode(parsed.protectedPart), tagLength: 128 },
      key,
      concat(parsed.ciphertext, parsed.tag)
    ))
  } catch {
    throw new JweError('decrypt_failed', 'Authentication failed')
  }
}

export interface OpenOptions {
  resolveKey: (kid: string) => CryptoKey | undefined
  expectedRid?: string
  now?: number
  maxSkewSeconds?: number
}

export interface OpenedJwe {
  header: JweHeader
  plaintext: string
}

export async function openJwe(compact: string, options: OpenOptions): Promise<OpenedJwe> {
  const parsed = parseJwe(compact)
  const { header } = parsed
  if (typeof header.kid !== 'string') throw new JweError('unknown_kid', 'Missing kid')
  const privateKey = options.resolveKey(header.kid)
  if (!privateKey) throw new JweError('unknown_kid', 'Unknown key id')
  if (options.expectedRid !== undefined && header.rid !== options.expectedRid) throw new JweError('rid_mismatch', 'Request id mismatch')
  const nowSeconds = Math.floor((options.now ?? Date.now()) / 1000)
  const skew = options.maxSkewSeconds ?? 120
  if (typeof header.iat !== 'number' || Math.abs(nowSeconds - header.iat) > skew) throw new JweError('stale', 'Timestamp outside the allowed window')
  const bytes = await decryptParsed(parsed, privateKey)
  let plaintext: string
  try {
    plaintext = decoder.decode(bytes)
  } catch {
    throw new JweError('malformed', 'Plaintext is not valid UTF-8')
  }
  return { header, plaintext }
}

export function encodeKeyHeader(jwk: PublicJwk & { kid: string }): string {
  return base64urlEncode(encoder.encode(JSON.stringify({ kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, kid: jwk.kid })))
}

export class KeyRing {
  private current!: KeyPair
  private previous: KeyPair | undefined
  private previousUntil = 0
  private initializing: Promise<void> | undefined

  private readonly rotationSeconds: number
  private readonly graceSeconds: number
  private readonly clock: () => number

  constructor(rotationSeconds: number, graceSeconds: number, clock: () => number = Date.now) {
    this.rotationSeconds = rotationSeconds
    this.graceSeconds = graceSeconds
    this.clock = clock
  }

  private async rotate(): Promise<void> {
    const next = await generateKeyPair(this.clock())
    if (this.current) {
      this.previous = this.current
      this.previousUntil = this.expiresAt(this.current) + this.graceSeconds * 1000
    }
    this.current = next
  }

  async ensure(): Promise<void> {
    const now = this.clock()
    if (this.previous && now > this.previousUntil) this.previous = undefined
    const due = !this.current || now - this.current.createdAt >= this.rotationSeconds * 1000
    if (!due) return
    this.initializing ??= this.rotate().finally(() => {
      this.initializing = undefined
    })
    await this.initializing
  }

  async getCurrent(): Promise<KeyPair> {
    await this.ensure()
    return this.current
  }

  private expiresAt(pair: KeyPair): number {
    return pair.createdAt + this.rotationSeconds * 1000
  }

  resolve(kid: string): CryptoKey | undefined {
    const now = this.clock()
    if (this.current?.kid === kid && now <= this.expiresAt(this.current) + this.graceSeconds * 1000) return this.current.privateKey
    if (this.previous?.kid === kid && now <= this.previousUntil) return this.previous.privateKey
    return undefined
  }
}
