import { base64urlDecode, base64urlEncode } from '../../shared/crypto/jwe'

export interface SigningParts {
  method: string
  target: string
  timestamp: string
  nonce: string
  requestId?: string
  responseKey?: string
  bodyHash: string
}

export interface RequestSigner {
  sign: (parts: { method: string, target: string, requestId?: string, responseKey?: string, body?: Uint8Array }) => Promise<Record<string, string>>
}

export interface RequestSignerOptions {
  keyId: string
  key: Uint8Array
  now?: () => number
  nonce?: () => string
}

const encoder = new TextEncoder()

export const SIGNING_KEY_ID_PATTERN = /^[A-Za-z0-9_-]{1,32}$/
export const MIN_SIGNING_KEY_BYTES = 32

export function decodeSigningKey(secret: string): Uint8Array {
  return base64urlDecode(secret)
}

export function canonicalString(parts: SigningParts): string {
  return [
    'v1',
    parts.method.toUpperCase(),
    parts.target,
    parts.timestamp,
    parts.nonce,
    parts.requestId ?? '',
    parts.responseKey ?? '',
    parts.bodyHash
  ].join('\n')
}

export async function sha256Hex(data: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', data as Uint8Array<ArrayBuffer>))
  return Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('')
}

export function createRequestSigner(options: RequestSignerOptions): RequestSigner {
  const now = options.now ?? Date.now
  const nonce = options.nonce ?? (() => base64urlEncode(globalThis.crypto.getRandomValues(new Uint8Array(16))))
  const hmacKey = globalThis.crypto.subtle.importKey(
    'raw',
    options.key as Uint8Array<ArrayBuffer>,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  )

  return {
    async sign(parts) {
      const timestamp = String(Math.floor(now() / 1000))
      const requestNonce = nonce()
      const canonical = canonicalString({
        method: parts.method,
        target: parts.target,
        timestamp,
        nonce: requestNonce,
        requestId: parts.requestId,
        responseKey: parts.responseKey,
        bodyHash: await sha256Hex(parts.body ?? new Uint8Array(0))
      })
      const mac = await globalThis.crypto.subtle.sign('HMAC', await hmacKey, encoder.encode(canonical))
      return {
        'x-signature-key-id': options.keyId,
        'x-signature-timestamp': timestamp,
        'x-signature-nonce': requestNonce,
        'x-signature': base64urlEncode(new Uint8Array(mac))
      }
    }
  }
}
