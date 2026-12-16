import { z } from 'zod';
import { webauthnProblems } from './webauthn.js';

const bool = (fallback: boolean) => z.stringbool().default(fallback);
const csv = (fallback: string, normalize: (v: string) => string) =>
  z
    .string()
    .default(fallback)
    .transform((value) => value.split(',').map((v) => normalize(v.trim())).filter(Boolean));

export const EMAIL_PROVIDERS = ['resend', 'sendgrid', 'outbox'] as const;
export const SMS_PROVIDER_NAMES = ['semaphore', 'twilio', 'outbox'] as const;
export const GEOIP_PROVIDERS = ['none', 'cloudflare', 'ipinfo'] as const;
export type GeoIpProviderName = (typeof GEOIP_PROVIDERS)[number];
export type EmailProviderName = (typeof EMAIL_PROVIDERS)[number];
export type SmsProviderName = (typeof SMS_PROVIDER_NAMES)[number];

export const identityEnvShape = {
  OTP_PEPPER: z.string().refine((v) => Buffer.byteLength(v) >= 32, 'must be at least 32 bytes (openssl rand -base64 48)'),
  OTP_SMS_MAX_PER_HOUR: z.coerce.number().int().min(1).max(100_000).default(500),
  OTP_LIMITS_ENABLED: bool(true),
  WEB_BASE_URL: z.url().default('http://localhost:3001'),
  NOTIFICATIONS_STORE_CONTENT: bool(false),
  NOTIFICATIONS_RETRY_INTERVAL_MS: z.coerce.number().int().min(0).max(3_600_000).default(10_000),
  NOTIFICATIONS_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(20).default(5),
  NOTIFICATIONS_RETENTION_DAYS: z.coerce.number().int().min(0).max(3650).default(180),

  EMAIL_PROVIDER: z.enum(EMAIL_PROVIDERS).default('outbox'),
  EMAIL_FROM: z.string().min(3).max(320).default('Boilerplate <no-reply@example.com>'),
  EMAIL_BRAND_NAME: z.string().trim().min(1).max(64).optional(),
  EMAIL_BRAND_COLOR: z.string().regex(/^#[0-9a-f]{6}$/i, 'must look like #007F45').default('#007F45'),
  EMAIL_LOGO_URL: z.url({ protocol: /^https$/ }).optional(),
  RESEND_API_KEY: z.string().min(1).optional(),
  SENDGRID_API_KEY: z.string().min(1).optional(),

  SMS_PROVIDERS: csv('outbox', (v) => v.toLowerCase()).pipe(z.array(z.enum(SMS_PROVIDER_NAMES)).min(1)),
  SMS_ALLOWED_COUNTRIES: csv('PH', (v) => v.toUpperCase()).pipe(z.array(z.string().regex(/^[A-Z]{2}$/, 'ISO 3166-1 alpha-2 codes'))),
  SEMAPHORE_API_KEY: z.string().min(1).optional(),
  SEMAPHORE_SENDER_NAME: z.string().min(1).max(11).optional(),
  TWILIO_ACCOUNT_SID: z.string().min(1).optional(),
  TWILIO_AUTH_TOKEN: z.string().min(1).optional(),
  TWILIO_FROM: z.string().min(1).optional(),

  GEOIP_PROVIDER: z.enum(GEOIP_PROVIDERS).default('none'),
  IPINFO_TOKEN: z.string().min(1).optional(),
  SESSION_CACHE_TTL_MS: z.coerce.number().int().min(0).max(30_000).default(5_000),
  SESSION_RETENTION_DAYS: z.coerce.number().int().min(1).max(365).default(30),

  // Passkeys. The defaults come from WEB_BASE_URL (its host and origin); set them when the web app is served from another domain.
  WEBAUTHN_RP_ID: z.string().trim().min(1).max(253).optional(),
  WEBAUTHN_RP_NAME: z.string().trim().min(1).max(64).optional(),
  WEBAUTHN_ORIGINS: csv('', (v) => v.replace(/\/+$/, '')),
};

interface IdentityEnvFields {
  NODE_ENV: string;
  WEB_BASE_URL: string;
  MFA_ISSUER?: string | undefined;
  WEBAUTHN_RP_ID?: string | undefined;
  WEBAUTHN_RP_NAME?: string | undefined;
  WEBAUTHN_ORIGINS: string[];
  OTP_LIMITS_ENABLED: boolean;
  NOTIFICATIONS_STORE_CONTENT: boolean;
  EMAIL_PROVIDER: EmailProviderName;
  RESEND_API_KEY?: string | undefined;
  SENDGRID_API_KEY?: string | undefined;
  SMS_PROVIDERS: SmsProviderName[];
  SEMAPHORE_API_KEY?: string | undefined;
  TWILIO_ACCOUNT_SID?: string | undefined;
  TWILIO_AUTH_TOKEN?: string | undefined;
  TWILIO_FROM?: string | undefined;
  GEOIP_PROVIDER: GeoIpProviderName;
  IPINFO_TOKEN?: string | undefined;
}

export function refineIdentityEnv(env: IdentityEnvFields, ctx: z.RefinementCtx): void {
  const need = (name: keyof IdentityEnvFields, message: string) => {
    if (!env[name]) ctx.addIssue({ code: 'custom', path: [name], message });
  };
  if (env.NODE_ENV === 'production' && !env.OTP_LIMITS_ENABLED) {
    ctx.addIssue({ code: 'custom', path: ['OTP_LIMITS_ENABLED'], message: 'must stay on in production' });
  }
  if (env.NODE_ENV === 'production' && env.NOTIFICATIONS_STORE_CONTENT) {
    ctx.addIssue({ code: 'custom', path: ['NOTIFICATIONS_STORE_CONTENT'], message: 'must stay off in production: it stores codes and reset links as readable text' });
  }
  for (const problem of webauthnProblems(env)) ctx.addIssue({ code: 'custom', path: [problem.key], message: problem.message });
  if (env.EMAIL_PROVIDER === 'resend') need('RESEND_API_KEY', 'required when EMAIL_PROVIDER=resend');
  if (env.EMAIL_PROVIDER === 'sendgrid') need('SENDGRID_API_KEY', 'required when EMAIL_PROVIDER=sendgrid');
  if (env.GEOIP_PROVIDER === 'ipinfo') need('IPINFO_TOKEN', 'required when GEOIP_PROVIDER=ipinfo');
  if (env.SMS_PROVIDERS.includes('semaphore')) need('SEMAPHORE_API_KEY', 'required when SMS_PROVIDERS includes semaphore');
  if (env.SMS_PROVIDERS.includes('twilio')) {
    need('TWILIO_ACCOUNT_SID', 'required when SMS_PROVIDERS includes twilio');
    need('TWILIO_AUTH_TOKEN', 'required when SMS_PROVIDERS includes twilio');
    need('TWILIO_FROM', 'required when SMS_PROVIDERS includes twilio');
  }
}
