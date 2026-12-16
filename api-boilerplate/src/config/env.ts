import { z } from 'zod';
import { parseSigningKeys } from '../common/crypto/request-signing.js';
import { identityEnvShape, refineIdentityEnv } from './identity-env.js';
import { refineSystemEnv, systemEnvShape } from './system-env.js';
import { queueEnvShape, refineQueueEnv } from './queue-env.js';
import { replicaEnvShape } from './replica-env.js';
import { parseSsoSigningKeys, refineSsoEnv, ssoEnvShape } from './sso-env.js';

export const DATABASE_TYPES = ['postgres', 'mysql', 'mssql'] as const;
export type DatabaseType = (typeof DATABASE_TYPES)[number];

const duration = z.string().regex(/^\d+(ms|s|m|h|d)$/, 'expected a duration such as 15m, 7d');
/** Values copied from .env.example or test/env/*.env; a public secret lets anyone forge tokens. */
const PLACEHOLDER_SECRET = /change-me|dev_password|not-for-production|replace-me|^(password|secret)/i;
const PRODUCTION_SECRETS = ['JWT_ACCESS_SECRET', 'MFA_ENCRYPTION_KEY', 'METRICS_TOKEN', 'OTP_PEPPER', 'DB_PASSWORD', 'DB_REPLICA_PASSWORD', 'REDIS_URL', 'CONFIG_MASTER_KEY', 'SEED_ADMIN_PASSWORD', 'SEED_DEV_PASSWORD'] as const;
const bool = (fallback: boolean) => z.stringbool().default(fallback);

/** Days audit data is kept: 0 keeps it forever, anything else is at least 3 months (90 days) and at most 10 years. */
const retentionDays = (fallback: number) =>
  z.coerce
    .number()
    .int()
    .refine((days) => days === 0 || (days >= 90 && days <= 3650), 'must be 0 (keep forever) or between 90 and 3650 days')
    .default(fallback);

export const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    HOST: z.string().default('0.0.0.0'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    TRUST_PROXY: z.coerce.number().int().min(0).max(10).default(0),
    CORS_ORIGINS: z
      .string()
      .default('')
      .transform((value) => value.split(',').map((o) => o.trim()).filter(Boolean)),
    BODY_LIMIT: z.string().default('100kb'),
    SWAGGER_ENABLED: z.stringbool().optional(),
    LOG_JSON: z.stringbool().optional(),
    // Log files (docs/build/logs.md). On in development and production, off in tests unless set.
    LOG_FILE_ENABLED: z.stringbool().optional(),
    LOG_DIR: z.string().min(1).default('logs'),
    LOG_FILE_MAX_MB: z.coerce.number().min(0.01).max(1024).default(10),
    LOG_FILE_RETENTION_DAYS: z.coerce.number().int().min(0).max(3650).default(14),
    LOG_FILE_MAX_TOTAL_MB: z.coerce.number().min(0).max(1_000_000).default(500),

    DB_TYPE: z.enum(DATABASE_TYPES).default('postgres'),
    DB_HOST: z.string().default('localhost'),
    DB_PORT: z.coerce.number().int().min(1).max(65535).optional(),
    DB_USERNAME: z.string().min(1),
    DB_PASSWORD: z.string().min(1),
    DB_NAME: z.string().regex(/^[A-Za-z0-9_]+$/, 'letters, digits and underscores only'),
    DB_SSL: bool(false),
    DB_SSL_REJECT_UNAUTHORIZED: bool(true),
    DB_POOL_SIZE: z.coerce.number().int().min(1).max(200).default(10),
    DB_MIGRATIONS_RUN: bool(false),
    DB_LOGGING: bool(false),
    ...replicaEnvShape,

    JWT_ACCESS_SECRET: z.string().min(32, 'must be at least 32 characters (openssl rand -base64 48)'),
    JWT_ISSUER: z.string().default('api-boilerplate'),
    JWT_AUDIENCE: z.string().default('api-boilerplate'),
    ACCESS_TOKEN_TTL: duration.default('15m'),
    REFRESH_TOKEN_TTL: duration.default('7d'),
    REFRESH_TOKEN_ABSOLUTE_TTL: duration.default('30d'),

    MFA_ENCRYPTION_KEY: z.string().min(32, 'must be at least 32 characters (openssl rand -base64 48)'),
    MFA_ISSUER: z.string().default('NestJS RBAC ABAC'),

    PASSWORD_HASH_LOG_N: z.coerce.number().int().min(10).max(22).default(17),
    LOGIN_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(100).default(5),
    LOGIN_LOCKOUT_MINUTES: z.coerce.number().int().min(1).max(1440).default(15),

    THROTTLE_TTL_MS: z.coerce.number().int().min(1000).default(60_000),
    THROTTLE_LIMIT: z.coerce.number().int().min(1).default(120),
    AUTH_THROTTLE_LIMIT: z.coerce.number().int().min(1).default(10),

    RESPONSE_ENCRYPTION: z.enum(['off', 'optional', 'required']).default('optional'),

    REQUEST_SIGNING: z.enum(['off', 'required']).default('off'),
    REQUEST_SIGNING_KEYS: z.string().default(''),

    POLICY_CACHE_TTL_MS: z.coerce.number().int().min(0).max(300_000).default(5_000),

    AUDIT_LOG_ENABLED: bool(true),
    AUDIT_LOG_STDOUT: bool(true),
    // Days audit data is kept before it is deleted; 0 keeps it forever, anything else is at least 3 months. Settings can override both.
    AUDIT_LOG_RETENTION_DAYS: retentionDays(90),
    AUDIT_TRAIL_RETENTION_DAYS: retentionDays(365),
    METRICS_ENABLED: bool(true),
    METRICS_TOKEN: z.string().min(16, 'must be at least 16 characters').optional(),

    SEED_ADMIN_EMAIL: z.email().optional(),
    SEED_ADMIN_PASSWORD: z.string().optional(),
    SEED_DEV_EMAIL: z.email().optional(),
    SEED_DEV_PASSWORD: z.string().optional(),

    ...identityEnvShape,
    ...systemEnvShape,
    ...ssoEnvShape,
    ...queueEnvShape,

    GOOGLE_CLIENT_ID: z.string().min(1).optional(),
    GOOGLE_CLIENT_SECRET: z.string().min(1).optional(),
    FACEBOOK_APP_ID: z.string().min(1).optional(),
    FACEBOOK_APP_SECRET: z.string().min(1).optional(),
    OAUTH_REDIRECT_URIS: z
      .string()
      .default('')
      .transform((value) => value.split(',').map((o) => o.trim()).filter(Boolean)),
  })
  .superRefine((env, ctx) => {
    refineIdentityEnv(env, ctx);
    refineSystemEnv(env, ctx);
    refineSsoEnv(env, ctx);
    refineQueueEnv(env, ctx);
    let signingSecrets: string[] = [];
    try {
      const keys = parseSigningKeys(env.REQUEST_SIGNING_KEYS);
      signingSecrets = env.REQUEST_SIGNING_KEYS.split(',').map((pair) => pair.slice(pair.indexOf(':') + 1).trim());
      if (env.REQUEST_SIGNING === 'required' && keys.length === 0) {
        ctx.addIssue({ code: 'custom', path: ['REQUEST_SIGNING_KEYS'], message: 'at least one kid:secret pair is required when REQUEST_SIGNING=required' });
      }
    } catch (error) {
      ctx.addIssue({ code: 'custom', path: ['REQUEST_SIGNING_KEYS'], message: error instanceof Error ? error.message : 'invalid' });
    }
    if (env.NODE_ENV !== 'production') return;
    if (signingSecrets.some((secret) => PLACEHOLDER_SECRET.test(secret))) {
      ctx.addIssue({ code: 'custom', path: ['REQUEST_SIGNING_KEYS'], message: 'replace the placeholder with a random secret (see .env.example)' });
    }
    for (const key of PRODUCTION_SECRETS) {
      const value = env[key];
      if (value && PLACEHOLDER_SECRET.test(value)) {
        ctx.addIssue({ code: 'custom', path: [key], message: 'replace the placeholder with a random secret (openssl rand -base64 48)' });
      }
    }
  })
  .transform((env) => ({
    ...env,
    REQUEST_SIGNING_KEYS: parseSigningKeys(env.REQUEST_SIGNING_KEYS),
    SSO_SIGNING_KEYS: parseSsoSigningKeys(env.SSO_SIGNING_KEYS),
    DB_PORT: env.DB_PORT ?? { postgres: 5432, mysql: 3306, mssql: 1433 }[env.DB_TYPE],
    SWAGGER_ENABLED: env.SWAGGER_ENABLED ?? env.NODE_ENV !== 'production',
    LOG_JSON: env.LOG_JSON ?? env.NODE_ENV === 'production',
    LOG_FILE_ENABLED: env.LOG_FILE_ENABLED ?? env.NODE_ENV !== 'test',
  }));

export type Env = z.output<typeof envSchema>;

let cached: Env | undefined;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    const issues = result.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid environment configuration:\n${issues}`);
  }
  return result.data;
}

export function env(): Env {
  cached ??= loadEnv();
  return cached;
}

export function resetEnvCache(): void {
  cached = undefined;
}
