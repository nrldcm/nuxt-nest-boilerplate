import { describe, expect, it } from 'vitest'
import { EnvError, parseEnv } from '../../server/utils/env'

const valid = {
  apiBaseUrl: 'http://localhost:3000/',
  sessionPassword: 'x'.repeat(40)
}

const SECRET = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8'
const prod = {
  ...valid,
  apiSigningKeyId: 'k1',
  apiSigningKey: SECRET,
  turnstileSiteKey: 'site',
  turnstileSecretKey: 'secret'
}

describe('parseEnv', () => {
  it('applies defaults and normalises values', () => {
    const env = parseEnv(valid, false)
    expect(env.apiBaseUrl).toBe('http://localhost:3000')
    expect(env.apiResponseEncryption).toBe('required')
    expect(env.responseKeyRotationSeconds).toBe(300)
    expect(env.cookieSecure).toBe(false)
    expect(env.allowedOrigins).toEqual(['http://localhost:3001', 'http://127.0.0.1:3001'])
    expect(env.forwardClientIp).toBe(true)
    expect(env.trustProxy).toBe(false)
  })

  it('treats empty strings as unset (runtime config placeholders)', () => {
    const env = parseEnv({ ...valid, upstreamTimeoutMs: '', appOrigins: '', sessionCookieSecure: '' }, false)
    expect(env.upstreamTimeoutMs).toBe(15_000)
  })

  it('parses origins and env-style numbers and booleans', () => {
    const env = parseEnv({ ...valid, appOrigins: 'https://app.example.com/, http://localhost:3001', responseKeyRotationSeconds: '120', forwardClientIp: 'false', sessionCookieSecure: 'true' }, false)
    expect(env.allowedOrigins).toEqual(['https://app.example.com', 'http://localhost:3001'])
    expect(env.responseKeyRotationSeconds).toBe(120)
    expect(env.forwardClientIp).toBe(false)
    expect(env.cookieSecure).toBe(true)
  })

  it('names the environment variable of each invalid setting', () => {
    expect(() => parseEnv({}, false)).toThrow(EnvError)
    try {
      parseEnv({ apiBaseUrl: 'ftp://x', sessionPassword: 'short', apiResponseEncryption: 'sometimes' }, false)
      expect.unreachable()
    } catch (error) {
      const message = (error as Error).message
      expect(message).toContain('NUXT_API_BASE_URL')
      expect(message).toContain('NUXT_SESSION_PASSWORD')
      expect(message).toContain('NUXT_API_RESPONSE_ENCRYPTION')
    }
  })

  it('rejects malformed origins and out-of-range rotation', () => {
    expect(() => parseEnv({ ...valid, appOrigins: 'not a url' }, false)).toThrow(/NUXT_APP_ORIGINS/)
    expect(() => parseEnv({ ...valid, responseKeyRotationSeconds: '5' }, false)).toThrow(/NUXT_RESPONSE_KEY_ROTATION_SECONDS/)
  })

  it('is stricter in production', () => {
    expect(() => parseEnv(valid, true)).toThrow(/NUXT_APP_ORIGINS/)
    expect(() => parseEnv({ ...prod, appOrigins: 'https://app.example.com', sessionPassword: `change-me-${'x'.repeat(30)}` }, true)).toThrow(/NUXT_SESSION_PASSWORD/)
    const env = parseEnv({ ...prod, appOrigins: 'https://app.example.com' }, true)
    expect(env.cookieSecure).toBe(true)
    expect(env.allowedOrigins).toEqual(['https://app.example.com'])
  })

  it('leaves signing and Turnstile off in development when unset', () => {
    const env = parseEnv(valid, false)
    expect(env.signing).toBeUndefined()
    expect(env.turnstile).toBeUndefined()
  })

  it('decodes the signing key and validates it', () => {
    const env = parseEnv({ ...valid, apiSigningKeyId: 'k1', apiSigningKey: SECRET }, false)
    expect(env.signing?.keyId).toBe('k1')
    expect(env.signing?.key).toHaveLength(32)
    expect(() => parseEnv({ ...valid, apiSigningKeyId: 'k1', apiSigningKey: 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHg' }, false)).toThrow(/NUXT_API_SIGNING_KEY: must decode to at least 32 bytes/)
    expect(() => parseEnv({ ...valid, apiSigningKeyId: 'k1', apiSigningKey: 'not base64url!!' }, false)).toThrow(/NUXT_API_SIGNING_KEY/)
    expect(() => parseEnv({ ...valid, apiSigningKeyId: 'bad id', apiSigningKey: SECRET }, false)).toThrow(/NUXT_API_SIGNING_KEY_ID/)
    expect(() => parseEnv({ ...valid, apiSigningKeyId: 'k'.repeat(33), apiSigningKey: SECRET }, false)).toThrow(/NUXT_API_SIGNING_KEY_ID/)
  })

  it('requires the signing key id and key together', () => {
    expect(() => parseEnv({ ...valid, apiSigningKeyId: 'k1' }, false)).toThrow(/NUXT_API_SIGNING_KEY/)
    expect(() => parseEnv({ ...valid, apiSigningKey: SECRET }, false)).toThrow(/NUXT_API_SIGNING_KEY_ID/)
  })

  it('requires request signing in production', () => {
    const { apiSigningKeyId: _id, apiSigningKey: _key, ...withoutSigning } = prod
    expect(() => parseEnv({ ...withoutSigning, appOrigins: 'https://app.example.com' }, true)).toThrow(/NUXT_API_SIGNING_KEY_ID, NUXT_API_SIGNING_KEY: required in production/)
  })

  it('requires Turnstile in production and both keys together everywhere', () => {
    const { turnstileSiteKey: _site, turnstileSecretKey: _secret, ...withoutTurnstile } = prod
    expect(() => parseEnv({ ...withoutTurnstile, appOrigins: 'https://app.example.com' }, true)).toThrow(/NUXT_PUBLIC_TURNSTILE_SITE_KEY, NUXT_TURNSTILE_SECRET_KEY: required in production/)
    expect(() => parseEnv({ ...valid, turnstileSiteKey: 'site' }, false)).toThrow(/NUXT_TURNSTILE_SECRET_KEY/)
    expect(() => parseEnv({ ...valid, turnstileSecretKey: 'secret' }, false)).toThrow(/NUXT_PUBLIC_TURNSTILE_SITE_KEY/)
  })

  it('exposes the Turnstile configuration with optional hostname and action', () => {
    const env = parseEnv({ ...valid, turnstileSiteKey: 'site', turnstileSecretKey: 'secret', turnstileExpectedHostname: 'console.example.com', turnstileExpectedAction: 'login' }, false)
    expect(env.turnstile).toEqual({ siteKey: 'site', secretKey: 'secret', expectedHostname: 'console.example.com', expectedAction: 'login' })
  })
})
