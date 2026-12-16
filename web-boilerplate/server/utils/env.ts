import * as z from 'zod'
import { MIN_SIGNING_KEY_BYTES, SIGNING_KEY_ID_PATTERN, decodeSigningKey } from './signing'

const bool = z.union([z.boolean(), z.enum(['true', 'false'])]).transform(v => v === true || v === 'true')

const originList = z.string().transform((value, ctx) => {
  const origins: string[] = []
  for (const item of value.split(',').map(s => s.trim()).filter(Boolean)) {
    try {
      const url = new URL(item)
      if (!['http:', 'https:'].includes(url.protocol)) throw new Error('protocol')
      origins.push(url.origin)
    } catch {
      ctx.addIssue({ code: 'custom', message: `"${item}" is not a valid origin` })
    }
  }
  return origins
})

const signingKey = z.string().transform((value, ctx) => {
  try {
    const bytes = decodeSigningKey(value)
    if (bytes.length >= MIN_SIGNING_KEY_BYTES) return bytes
    ctx.addIssue({ code: 'custom', message: `must decode to at least ${MIN_SIGNING_KEY_BYTES} bytes (base64url)` })
  } catch {
    ctx.addIssue({ code: 'custom', message: 'must be base64url without padding' })
  }
  return z.NEVER
})

export const envSchema = z.object({
  apiBaseUrl: z.url({ protocol: /^https?$/, message: 'must be an http(s) URL' }).transform(v => v.replace(/\/+$/, '')),
  sessionPassword: z.string().min(32, 'must be at least 32 characters'),
  sessionCookieSecure: bool.optional(),
  sessionMaxAgeSeconds: z.coerce.number().int().min(60).max(60 * 60 * 24 * 30).default(60 * 60 * 24 * 7),
  appOrigins: originList.default([]),
  apiResponseEncryption: z.enum(['off', 'optional', 'required']).default('required'),
  responseKeyRotationSeconds: z.coerce.number().int().min(30).max(86_400).default(300),
  rpcKeyRotationSeconds: z.coerce.number().int().min(30).max(86_400).default(600),
  upstreamTimeoutMs: z.coerce.number().int().min(1000).max(120_000).default(15_000),
  refreshGraceSeconds: z.coerce.number().int().min(0).max(120).default(20),
  forwardClientIp: bool.default(true),
  trustProxy: bool.default(false),
  rateLimitPerMinute: z.coerce.number().int().min(10).max(100_000).default(600),
  loginRateLimitPerMinute: z.coerce.number().int().min(1).max(1000).default(10),
  logFileEnabled: bool.optional(),
  logDir: z.string().min(1).optional(),
  logFileMaxMb: z.coerce.number().min(0.01).max(1024).default(10),
  logFileRetentionDays: z.coerce.number().int().min(0).max(3650).default(14),
  logFileMaxTotalMb: z.coerce.number().min(0).max(1_000_000).default(500),
  logTimeZone: z.string().min(1).default('Asia/Manila'),
  apiSigningKeyId: z.string().regex(SIGNING_KEY_ID_PATTERN, 'must be 1-32 characters of A-Z a-z 0-9 _ -').optional(),
  apiSigningKey: signingKey.optional(),
  turnstileSiteKey: z.string().max(200).optional(),
  turnstileSecretKey: z.string().max(200).optional(),
  turnstileExpectedHostname: z.string().max(253).optional(),
  turnstileExpectedAction: z.string().max(32).optional()
})

export interface SigningConfig {
  keyId: string
  key: Uint8Array
}

export interface TurnstileConfig {
  siteKey: string
  secretKey: string
  expectedHostname?: string
  expectedAction?: string
}

export type AppEnv = Omit<z.output<typeof envSchema>, 'apiSigningKeyId' | 'apiSigningKey' | 'turnstileSiteKey' | 'turnstileSecretKey' | 'turnstileExpectedHostname' | 'turnstileExpectedAction'> & {
  production: boolean
  cookieSecure: boolean
  allowedOrigins: string[]
  signing?: SigningConfig
  turnstile?: TurnstileConfig
}

export class EnvError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'EnvError'
  }
}

const ENV_NAMES: Record<string, string> = {
  apiBaseUrl: 'NUXT_API_BASE_URL',
  sessionPassword: 'NUXT_SESSION_PASSWORD',
  sessionCookieSecure: 'NUXT_SESSION_COOKIE_SECURE',
  sessionMaxAgeSeconds: 'NUXT_SESSION_MAX_AGE_SECONDS',
  appOrigins: 'NUXT_APP_ORIGINS',
  apiResponseEncryption: 'NUXT_API_RESPONSE_ENCRYPTION',
  responseKeyRotationSeconds: 'NUXT_RESPONSE_KEY_ROTATION_SECONDS',
  rpcKeyRotationSeconds: 'NUXT_RPC_KEY_ROTATION_SECONDS',
  upstreamTimeoutMs: 'NUXT_UPSTREAM_TIMEOUT_MS',
  refreshGraceSeconds: 'NUXT_REFRESH_GRACE_SECONDS',
  forwardClientIp: 'NUXT_FORWARD_CLIENT_IP',
  trustProxy: 'NUXT_TRUST_PROXY',
  rateLimitPerMinute: 'NUXT_RATE_LIMIT_PER_MINUTE',
  loginRateLimitPerMinute: 'NUXT_LOGIN_RATE_LIMIT_PER_MINUTE',
  logFileEnabled: 'NUXT_LOG_FILE_ENABLED',
  logDir: 'NUXT_LOG_DIR',
  logFileMaxMb: 'NUXT_LOG_FILE_MAX_MB',
  logFileRetentionDays: 'NUXT_LOG_FILE_RETENTION_DAYS',
  logFileMaxTotalMb: 'NUXT_LOG_FILE_MAX_TOTAL_MB',
  logTimeZone: 'NUXT_LOG_TIME_ZONE',
  apiSigningKeyId: 'NUXT_API_SIGNING_KEY_ID',
  apiSigningKey: 'NUXT_API_SIGNING_KEY',
  turnstileSiteKey: 'NUXT_PUBLIC_TURNSTILE_SITE_KEY',
  turnstileSecretKey: 'NUXT_TURNSTILE_SECRET_KEY',
  turnstileExpectedHostname: 'NUXT_TURNSTILE_EXPECTED_HOSTNAME',
  turnstileExpectedAction: 'NUXT_TURNSTILE_EXPECTED_ACTION'
}

function invalid(...lines: string[]): EnvError {
  return new EnvError(`Invalid environment configuration:\n${lines.map(line => `  ${line}`).join('\n')}`)
}

function clean(raw: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(raw)) {
    if (value !== '' && value !== undefined && value !== null) out[key] = value
  }
  return out
}

export function parseEnv(raw: Record<string, unknown>, production: boolean): AppEnv {
  const result = envSchema.safeParse(clean(raw))
  if (!result.success) {
    const lines = result.error.issues.map((issue) => {
      const key = String(issue.path[0] ?? '')
      return `  ${ENV_NAMES[key] ?? key}: ${issue.message}`
    })
    throw new EnvError(`Invalid environment configuration:\n${lines.join('\n')}`)
  }
  const { apiSigningKeyId, apiSigningKey, turnstileSiteKey, turnstileSecretKey, turnstileExpectedHostname, turnstileExpectedAction, ...env } = result.data
  if (production && env.appOrigins.length === 0) {
    throw new EnvError('Invalid environment configuration:\n  NUXT_APP_ORIGINS: required in production (comma-separated public origins of this app)')
  }
  if (production && /^(change-me|password|secret)/i.test(env.sessionPassword)) {
    throw new EnvError('Invalid environment configuration:\n  NUXT_SESSION_PASSWORD: replace the placeholder with a random secret')
  }
  if (Boolean(apiSigningKeyId) !== Boolean(apiSigningKey)) {
    throw invalid(`${apiSigningKeyId ? ENV_NAMES.apiSigningKey : ENV_NAMES.apiSigningKeyId}: set both NUXT_API_SIGNING_KEY_ID and NUXT_API_SIGNING_KEY, or neither`)
  }
  if (production && !apiSigningKey) {
    throw invalid('NUXT_API_SIGNING_KEY_ID, NUXT_API_SIGNING_KEY: required in production (request signing)')
  }
  if (Boolean(turnstileSiteKey) !== Boolean(turnstileSecretKey)) {
    throw invalid(`${turnstileSiteKey ? ENV_NAMES.turnstileSecretKey : ENV_NAMES.turnstileSiteKey}: set both NUXT_PUBLIC_TURNSTILE_SITE_KEY and NUXT_TURNSTILE_SECRET_KEY, or neither`)
  }
  if (production && !turnstileSiteKey) {
    throw invalid('NUXT_PUBLIC_TURNSTILE_SITE_KEY, NUXT_TURNSTILE_SECRET_KEY: required in production (Cloudflare Turnstile)')
  }
  const allowedOrigins = env.appOrigins.length > 0 ? env.appOrigins : ['http://localhost:3001', 'http://127.0.0.1:3001']
  return {
    ...env,
    production,
    allowedOrigins,
    cookieSecure: env.sessionCookieSecure ?? production,
    ...(apiSigningKeyId && apiSigningKey ? { signing: { keyId: apiSigningKeyId, key: apiSigningKey } } : {}),
    ...(turnstileSiteKey && turnstileSecretKey
      ? {
          turnstile: {
            siteKey: turnstileSiteKey,
            secretKey: turnstileSecretKey,
            ...(turnstileExpectedHostname ? { expectedHostname: turnstileExpectedHostname } : {}),
            ...(turnstileExpectedAction ? { expectedAction: turnstileExpectedAction } : {})
          }
        }
      : {})
  }
}

let cached: AppEnv | undefined

export function getEnv(): AppEnv {
  if (!cached) {
    const config = useRuntimeConfig() as unknown as Record<string, unknown> & { public?: { turnstileSiteKey?: string } }
    cached = parseEnv({ ...config, turnstileSiteKey: config.public?.turnstileSiteKey }, !import.meta.dev)
  }
  return cached
}
