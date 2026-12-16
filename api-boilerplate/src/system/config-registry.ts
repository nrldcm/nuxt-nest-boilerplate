import { z } from 'zod';
import type { ConfigTarget } from './entities/config-version.entity.js';

export const CONFIG_GROUPS = ['Security', 'Auth', 'MFA', 'Notifications', 'Database pool', 'Throttling', 'Observability', 'Scheduling', 'Web'] as const;
export type ConfigGroup = (typeof CONFIG_GROUPS)[number];
export const CONFIG_TYPES = ['string', 'int', 'bool', 'enum', 'url', 'list', 'secret'] as const;
export type ConfigType = (typeof CONFIG_TYPES)[number];
export type ReloadMode = 'hot' | 'restart';

export interface ConfigKeyDefinition {
  key: string;
  service: ConfigTarget;
  group: ConfigGroup;
  type: ConfigType;
  reload: ReloadMode;
  description: string;
  /** Read from the real environment before the database is available: shown, never editable. */
  bootstrap: boolean;
  values?: readonly string[];
}

type Options = { reload?: ReloadMode; values?: readonly string[] };

const entry = (service: ConfigTarget, bootstrap: boolean) => (key: string, group: ConfigGroup, type: ConfigType, description: string, options: Options = {}): ConfigKeyDefinition => ({
  key,
  service,
  group,
  type,
  reload: options.reload ?? 'restart',
  description,
  bootstrap,
  ...(options.values ? { values: options.values } : {}),
});

const editable = entry('api', false);
const fixed = entry('api', true);
const web = entry('web', false);

export const CONFIG_REGISTRY: readonly ConfigKeyDefinition[] = [
  fixed('NODE_ENV', 'Security', 'enum', 'Runtime mode', { values: ['development', 'test', 'production'] }),
  fixed('HOST', 'Security', 'string', 'Address the API listens on'),
  fixed('PORT', 'Security', 'int', 'Port the API listens on'),
  fixed('TRUST_PROXY', 'Security', 'int', 'Number of reverse proxies in front of the API; it decides which client IP the allowlist sees'),
  fixed('JWT_ACCESS_SECRET', 'Security', 'secret', 'Signs access tokens; rotating it signs everyone out'),
  fixed('JWT_ISSUER', 'Security', 'string', 'Issuer claim of access tokens'),
  fixed('JWT_AUDIENCE', 'Security', 'string', 'Audience claim of access tokens'),
  fixed('MFA_ENCRYPTION_KEY', 'MFA', 'secret', 'Encrypts authenticator secrets; changing it breaks every enrolled authenticator'),
  fixed('RESPONSE_ENCRYPTION', 'Security', 'enum', 'Response-body encryption mode; it must match the clients', { values: ['off', 'optional', 'required'] }),
  fixed('REQUEST_SIGNING', 'Security', 'enum', 'Request signing mode; it must match the clients', { values: ['off', 'required'] }),
  fixed('REQUEST_SIGNING_KEYS', 'Security', 'secret', 'Request signing keys; they are changed together with the web server'),
  fixed('CONFIG_MASTER_KEY', 'Security', 'secret', 'Encrypts the secrets stored by the system console'),
  fixed('SYSTEM_CONSOLE_ENABLED', 'Security', 'bool', 'Turns the system console on'),
  fixed('SYSTEM_CONSOLE_IP_ALLOWLIST', 'Security', 'list', 'CIDRs allowed to use the system console; empty allows any address'),
  fixed('SYSTEM_CONFIG_APPROVALS', 'Security', 'int', 'People needed to apply a change: 1, or 2 for four-eyes approval'),
  fixed('SYSTEM_CONFIG_SAFE_MODE', 'Security', 'bool', 'Ignores every stored override at boot (break-glass recovery)'),
  fixed('RESTART_SUPERVISED', 'Security', 'bool', 'Declares that a process manager starts the app again after it exits'),
  fixed('NOTIFICATIONS_STORE_CONTENT', 'Notifications', 'bool', 'Keeps message bodies, codes and links in the outbox (development only)'),
  fixed('SEED_ADMIN_EMAIL', 'Security', 'string', 'Email of the first super admin created by the seed'),
  fixed('SEED_ADMIN_PASSWORD', 'Security', 'secret', 'Password of the first super admin created by the seed'),
  fixed('SEED_DEV_EMAIL', 'Security', 'string', 'Email of the developer account created by the seed'),
  fixed('SEED_DEV_PASSWORD', 'Security', 'secret', 'Password of the developer account created by the seed'),
  fixed('SSO_ISSUER', 'Auth', 'url', 'Public origin of the single sign-on server'),
  fixed('SSO_SIGNING_KEYS', 'Auth', 'secret', 'Private keys that sign single sign-on ID tokens'),
  fixed('SSO_DIRECT_API_ACCESS', 'Auth', 'bool', 'Lets client apps call the API directly with single sign-on tokens'),
  fixed('SYSTEM_DRAIN_TIMEOUT_MS', 'Security', 'int', 'How long an instance finishes in-flight requests before it exits for a restart'),
  fixed('SYSTEM_HEARTBEAT_MS', 'Security', 'int', 'How often an instance reports to the console, in milliseconds'),
  fixed('SYSTEM_ROLLING_TIMEOUT_MS', 'Security', 'int', 'How long a rolling restart waits for a restarted instance to come back'),
  fixed('SCHEDULER_ENABLED', 'Scheduling', 'bool', 'Runs the scheduled-activity runner in this instance'),
  fixed('DB_TYPE', 'Database pool', 'enum', 'Database engine', { values: ['postgres', 'mysql', 'mssql'] }),
  fixed('DB_HOST', 'Database pool', 'string', 'Database host'),
  fixed('DB_PORT', 'Database pool', 'int', 'Database port'),
  fixed('DB_USERNAME', 'Database pool', 'string', 'Database user'),
  fixed('DB_PASSWORD', 'Database pool', 'secret', 'Database password'),
  fixed('DB_NAME', 'Database pool', 'string', 'Database name'),
  fixed('DB_SSL', 'Database pool', 'bool', 'Connects to the database over TLS'),
  fixed('DB_SSL_REJECT_UNAUTHORIZED', 'Database pool', 'bool', 'Rejects database certificates that cannot be verified'),
  fixed('DB_MIGRATIONS_RUN', 'Database pool', 'bool', 'Runs pending migrations at boot'),
  fixed('DB_READ_REPLICAS', 'Database pool', 'list', 'Read replica endpoints (host:port)'),
  fixed('DB_REPLICA_USERNAME', 'Database pool', 'string', 'Read replica user'),
  fixed('DB_REPLICA_PASSWORD', 'Database pool', 'secret', 'Read replica password'),
  fixed('DB_REPLICA_POOL_SIZE', 'Database pool', 'int', 'Connections per read replica'),

  editable('POLICY_CACHE_TTL_MS', 'Security', 'int', 'How long access policies are cached, in milliseconds'),
  editable('CORS_ORIGINS', 'Security', 'list', 'Browser origins allowed to call the API'),
  editable('BODY_LIMIT', 'Security', 'string', 'Largest accepted request body, for example 100kb'),
  editable('OTP_LIMITS_ENABLED', 'Security', 'bool', 'Limits how many SMS codes, and codes for confirming a new email address, can be requested; it must stay on in production'),
  editable('OTP_SMS_MAX_PER_HOUR', 'Security', 'int', 'Text-message codes the whole system may send per hour'),
  editable('OTP_PEPPER', 'Security', 'secret', 'Key for one-time codes; changing it invalidates codes already sent'),

  editable('ACCESS_TOKEN_TTL', 'Auth', 'string', 'Lifetime of an access token, for example 15m'),
  editable('REFRESH_TOKEN_TTL', 'Auth', 'string', 'Idle lifetime of a refresh token, for example 7d'),
  editable('REFRESH_TOKEN_ABSOLUTE_TTL', 'Auth', 'string', 'Longest lifetime of a sign-in, for example 30d'),
  editable('PASSWORD_HASH_LOG_N', 'Auth', 'int', 'Password hashing cost (a power of two exponent)'),
  editable('LOGIN_MAX_ATTEMPTS', 'Auth', 'int', 'Failed sign-ins before an account is locked'),
  editable('LOGIN_LOCKOUT_MINUTES', 'Auth', 'int', 'How long a locked account stays locked, in minutes'),
  editable('OAUTH_REDIRECT_URIS', 'Auth', 'list', 'Redirect URIs the web app may use for social sign-in'),
  editable('GOOGLE_CLIENT_ID', 'Auth', 'string', 'Google sign-in client id'),
  editable('GOOGLE_CLIENT_SECRET', 'Auth', 'secret', 'Google sign-in client secret'),
  editable('FACEBOOK_APP_ID', 'Auth', 'string', 'Facebook sign-in app id'),
  editable('FACEBOOK_APP_SECRET', 'Auth', 'secret', 'Facebook sign-in app secret'),

  editable('GEOIP_PROVIDER', 'Auth', 'enum', 'Where the approximate location of a sign-in comes from', { values: ['none', 'cloudflare', 'ipinfo'] }),
  editable('IPINFO_TOKEN', 'Auth', 'secret', 'IPinfo access token'),
  editable('SESSION_CACHE_TTL_MS', 'Auth', 'int', 'How long an ended sign-in is remembered in memory, in milliseconds'),
  editable('SESSION_RETENTION_DAYS', 'Auth', 'int', 'Days ended sign-ins are kept'),
  editable('SSO_CODE_TTL_SECONDS', 'Auth', 'int', 'Lifetime of a single sign-on authorization code, in seconds'),
  editable('SSO_ID_TOKEN_TTL', 'Auth', 'string', 'Lifetime of a single sign-on ID token, for example 5m'),
  editable('MFA_ISSUER', 'MFA', 'string', 'Name shown in authenticator apps'),
  fixed('WEBAUTHN_RP_ID', 'MFA', 'string', 'Domain passkeys are tied to (the web app host by default); changing it makes every saved passkey stop working'),
  fixed('WEBAUTHN_RP_NAME', 'MFA', 'string', 'Site name shown when someone adds or uses a passkey'),
  fixed('WEBAUTHN_ORIGINS', 'MFA', 'list', 'Web addresses that may ask for a passkey (the web app by default); production refuses http except localhost'),

  editable('WEB_BASE_URL', 'Notifications', 'url', 'Base URL of the web app used in email links'),
  editable('EMAIL_PROVIDER', 'Notifications', 'enum', 'Email provider', { values: ['resend', 'sendgrid', 'outbox'] }),
  editable('EMAIL_FROM', 'Notifications', 'string', 'Sender of emails'),
  editable('EMAIL_BRAND_NAME', 'Notifications', 'string', 'Name shown in emails; the sender name when empty'),
  editable('EMAIL_BRAND_COLOR', 'Notifications', 'string', 'Color of buttons and the logo tile in emails, for example #007F45'),
  editable('EMAIL_LOGO_URL', 'Notifications', 'url', 'Square https logo shown in emails; a letter tile when empty'),
  editable('RESEND_API_KEY', 'Notifications', 'secret', 'Resend API key'),
  editable('SENDGRID_API_KEY', 'Notifications', 'secret', 'SendGrid API key'),
  editable('SMS_PROVIDERS', 'Notifications', 'list', 'Ordered SMS providers: semaphore, twilio, outbox'),
  editable('SMS_ALLOWED_COUNTRIES', 'Notifications', 'list', 'ISO country codes that may receive SMS'),
  editable('SEMAPHORE_API_KEY', 'Notifications', 'secret', 'Semaphore API key'),
  editable('SEMAPHORE_SENDER_NAME', 'Notifications', 'string', 'Semaphore sender name'),
  editable('TWILIO_ACCOUNT_SID', 'Notifications', 'string', 'Twilio account SID'),
  editable('TWILIO_AUTH_TOKEN', 'Notifications', 'secret', 'Twilio auth token'),
  editable('TWILIO_FROM', 'Notifications', 'string', 'Twilio sender number or messaging service'),
  editable('NOTIFICATIONS_RETRY_INTERVAL_MS', 'Notifications', 'int', 'Delivery retry loop interval in milliseconds (0 turns it off)'),
  editable('NOTIFICATIONS_MAX_ATTEMPTS', 'Notifications', 'int', 'Delivery attempts per message'),
  editable('NOTIFICATIONS_RETENTION_DAYS', 'Notifications', 'int', 'Days in-app notifications are kept'),
  fixed('REDIS_URL', 'Notifications', 'secret', 'Redis that queues emails and texts; empty sends without a queue'),
  fixed('REDIS_KEY_PREFIX', 'Notifications', 'string', 'Start of every key this app writes in Redis'),
  fixed('REDIS_ALLOW_INSECURE', 'Notifications', 'bool', 'Production only: accepts a Redis on a private network without a password or TLS'),
  fixed('NOTIFICATIONS_WORKER', 'Notifications', 'bool', 'Sends the queued messages in this process; off when a separate worker runs'),
  editable('NOTIFICATIONS_CONCURRENCY', 'Notifications', 'int', 'Messages sent at the same time by this worker, per channel'),
  editable('NOTIFICATIONS_EMAIL_PER_SECOND', 'Notifications', 'int', 'Most emails this worker starts per second'),
  editable('NOTIFICATIONS_SMS_PER_SECOND', 'Notifications', 'int', 'Most texts this worker starts per second'),

  editable('DB_POOL_SIZE', 'Database pool', 'int', 'Database connections per instance'),
  editable('DB_LOGGING', 'Database pool', 'bool', 'Logs every SQL query'),

  editable('THROTTLE_TTL_MS', 'Throttling', 'int', 'Rate-limit window in milliseconds'),
  editable('THROTTLE_LIMIT', 'Throttling', 'int', 'Requests per window per client'),
  editable('AUTH_THROTTLE_LIMIT', 'Throttling', 'int', 'Sign-in requests per window per client'),

  editable('LOG_JSON', 'Observability', 'bool', 'Writes logs as JSON'),
  editable('LOG_FILE_ENABLED', 'Observability', 'bool', 'Writes the logs to files in the log folder, split by day and size'),
  fixed('LOG_DIR', 'Observability', 'string', 'Folder of the log files; a relative path starts in the API project folder'),
  editable('LOG_FILE_MAX_MB', 'Observability', 'int', 'Size in megabytes at which a log file is closed and a new part starts'),
  editable('LOG_FILE_RETENTION_DAYS', 'Observability', 'int', 'Days log files are kept before they are deleted (0 keeps them)'),
  editable('LOG_FILE_MAX_TOTAL_MB', 'Observability', 'int', 'Total size of all log files in megabytes; the oldest are deleted first (0 means no cap)'),
  editable('SWAGGER_ENABLED', 'Observability', 'bool', 'Serves the API documentation'),
  editable('AUDIT_LOG_ENABLED', 'Observability', 'bool', 'Stores an HTTP request log'),
  editable('AUDIT_LOG_STDOUT', 'Observability', 'bool', 'Prints the HTTP request log to the console'),
  editable('AUDIT_LOG_RETENTION_DAYS', 'Observability', 'int', 'Days audit logs and the HTTP request log are kept: 0 keeps them forever, otherwise at least 90. Settings can override it'),
  editable('AUDIT_TRAIL_RETENTION_DAYS', 'Observability', 'int', 'Days the audit trail is kept: 0 keeps it forever, otherwise at least 90. Settings can override it'),
  editable('METRICS_ENABLED', 'Observability', 'bool', 'Serves the metrics endpoint'),
  editable('METRICS_TOKEN', 'Observability', 'secret', 'Bearer token for the metrics endpoint'),

  editable('SCHEDULER_TICK_MS', 'Scheduling', 'int', 'How often the runner looks for due activities, in milliseconds'),
  editable('SCHEDULER_LEASE_SECONDS', 'Scheduling', 'int', 'How long an instance holds the lease on an activity'),
  editable('SCHEDULE_DEFAULT_TIMEZONE', 'Scheduling', 'string', 'Time zone of the organization: shown for new activities, and the clock of access rules on local days and times', { reload: 'hot' }),
  editable('SCHEDULE_MISSED_GRACE_MINUTES', 'Scheduling', 'int', 'An activity this many minutes late is marked failed instead of run', { reload: 'hot' }),

  web('upstreamTimeoutMs', 'Web', 'int', 'Milliseconds the web server waits for the API'),
  web('rateLimitPerMinute', 'Web', 'int', 'Requests per minute per client'),
  web('loginRateLimitPerMinute', 'Web', 'int', 'Sign-in requests per minute per client'),
  web('sessionMaxAgeSeconds', 'Web', 'int', 'Lifetime of a web session in seconds'),
  web('refreshGraceSeconds', 'Web', 'int', 'Seconds a refreshed token stays usable by concurrent requests'),
  web('appOrigins', 'Web', 'list', 'Origins allowed to use the web server'),
  web('forwardClientIp', 'Web', 'bool', 'Forwards the client IP to the API'),
  web('turnstileSecretKey', 'Web', 'secret', 'Turnstile secret key'),
];

export const WEB_KEY_SCHEMAS: Record<string, z.ZodType> = {
  upstreamTimeoutMs: z.coerce.number().int().min(1000).max(120_000),
  rateLimitPerMinute: z.coerce.number().int().min(10).max(100_000),
  loginRateLimitPerMinute: z.coerce.number().int().min(1).max(1000),
  sessionMaxAgeSeconds: z.coerce.number().int().min(60).max(60 * 60 * 24 * 30),
  refreshGraceSeconds: z.coerce.number().int().min(0).max(120),
  appOrigins: z.string().refine((value) => value.split(',').map((o) => o.trim()).filter(Boolean).every(isHttpOrigin), 'must be a comma-separated list of http(s) origins'),
  forwardClientIp: z.stringbool(),
  turnstileSecretKey: z.string().min(1).max(200),
};

function isHttpOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

const byService = (service: ConfigTarget) => new Map(CONFIG_REGISTRY.filter((definition) => definition.service === service).map((definition) => [definition.key, definition]));
const API_KEYS = byService('api');
const WEB_KEYS = byService('web');

export const registryFor = (service: ConfigTarget): ConfigKeyDefinition[] => CONFIG_REGISTRY.filter((definition) => definition.service === service);
export const findKey = (service: ConfigTarget, key: string): ConfigKeyDefinition | undefined => (service === 'api' ? API_KEYS : WEB_KEYS).get(key);
export const isSecretKey = (definition: ConfigKeyDefinition): boolean => definition.type === 'secret';
