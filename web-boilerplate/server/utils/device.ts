import type { H3Event } from 'h3'
import { base64urlEncode } from '../../shared/crypto/jwe'
import { getEnv } from './env'

const DEVICE_ID = /^[A-Za-z0-9_-]{32,64}$/
const TWO_YEARS_SECONDS = 60 * 60 * 24 * 730

export function ensureDeviceId(event: H3Event): string {
  const env = getEnv()
  const name = env.cookieSecure ? '__Host-did' : 'did'
  const existing = getCookie(event, name)
  if (existing && DEVICE_ID.test(existing)) return existing
  const id = base64urlEncode(globalThis.crypto.getRandomValues(new Uint8Array(32)))
  setCookie(event, name, id, { httpOnly: true, secure: env.cookieSecure, sameSite: 'lax', path: '/', maxAge: TWO_YEARS_SECONDS })
  return id
}
