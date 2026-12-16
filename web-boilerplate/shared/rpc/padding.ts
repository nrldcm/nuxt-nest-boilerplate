import { base64urlEncode } from '../crypto/jwe'

export const PAD_BUCKETS = [1024, 4096, 16_384, 65_536] as const
export const PAD_STEP = 65_536
export const PAD_FIELD = 'p'

export function bucketFor(size: number): number {
  for (const bucket of PAD_BUCKETS) if (size <= bucket) return bucket
  return Math.ceil(size / PAD_STEP) * PAD_STEP
}

function filler(length: number): string {
  const bytes = new Uint8Array(Math.ceil((length * 3) / 4))
  for (let offset = 0; offset < bytes.length; offset += 65_536) {
    globalThis.crypto.getRandomValues(bytes.subarray(offset, Math.min(offset + 65_536, bytes.length)))
  }
  return base64urlEncode(bytes).slice(0, length)
}

export function padJson(value: Record<string, unknown>): string {
  const base = new TextEncoder().encode(JSON.stringify({ ...value, [PAD_FIELD]: '' })).length
  return JSON.stringify({ ...value, [PAD_FIELD]: filler(bucketFor(base) - base) })
}

export function unpadJson<T extends object>(text: string): T {
  const value = JSON.parse(text) as unknown
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('not an object')
  const { [PAD_FIELD]: _pad, ...rest } = value as Record<string, unknown>
  return rest as T
}
