import { buildCsp } from '../utils/csp'
import { getEnv } from '../utils/env'

export default defineEventHandler((event) => {
  const env = getEnv()
  const nonce = globalThis.crypto.randomUUID().replace(/-/g, '')
  event.context.cspNonce = nonce

  const csp = buildCsp({ production: env.production, cookieSecure: env.cookieSecure, nonce, turnstile: Boolean(env.turnstile) })

  setResponseHeaders(event, {
    'content-security-policy': csp,
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'referrer-policy': 'no-referrer',
    'cross-origin-opener-policy': 'same-origin',
    'cross-origin-resource-policy': 'same-origin',
    'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
    'x-permitted-cross-domain-policies': 'none',
    ...(env.production && env.cookieSecure ? { 'strict-transport-security': 'max-age=63072000; includeSubDomains' } : {}),
    ...(event.path.startsWith('/_nuxt/') ? {} : { 'cache-control': 'no-store' })
  })
})
