// Puts every .env and .env.example in the same clear order, grouped into sections, without changing any value.
//   node scripts/env-organize.mjs            rewrites the files that exist
//   node scripts/env-organize.mjs --check    only reports what is out of place, for CI
// A setting that has no section yet goes under "Other": add it to a section below.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const check = process.argv.includes('--check');

const API = [
  ['App', 'Where the API runs and who may call it.', 'NODE_ENV HOST PORT TRUST_PROXY CORS_ORIGINS BODY_LIMIT WEB_BASE_URL SWAGGER_ENABLED LOG_JSON'],
  ['Database', 'DB_TYPE is postgres, mysql or mssql.', 'DB_TYPE DB_HOST DB_PORT DB_USERNAME DB_PASSWORD DB_NAME DB_SSL DB_SSL_REJECT_UNAUTHORIZED DB_POOL_SIZE DB_MIGRATIONS_RUN DB_LOGGING'],
  ['Database: read replicas', 'Optional. Lists and reports read from here; everything else uses the main database.', 'DB_READ_REPLICAS DB_REPLICA_USERNAME DB_REPLICA_PASSWORD DB_REPLICA_POOL_SIZE'],
  ['First accounts', 'Created by `npm run seed`. Remove them after the first seed in production.', 'SEED_ADMIN_EMAIL SEED_ADMIN_PASSWORD SEED_DEV_EMAIL SEED_DEV_PASSWORD'],
  ['Sign-in: tokens and passwords', 'How long a sign-in lasts, and when wrong passwords lock an account.', 'JWT_ACCESS_SECRET JWT_ISSUER JWT_AUDIENCE ACCESS_TOKEN_TTL REFRESH_TOKEN_TTL REFRESH_TOKEN_ABSOLUTE_TTL PASSWORD_HASH_LOG_N LOGIN_MAX_ATTEMPTS LOGIN_LOCKOUT_MINUTES'],
  ['Sign-in: two-step verification and codes', '', 'MFA_ENCRYPTION_KEY MFA_ISSUER OTP_PEPPER OTP_LIMITS_ENABLED OTP_SMS_MAX_PER_HOUR'],
  ['Sign-in: passkeys', 'Default to WEB_BASE_URL when empty.', 'WEBAUTHN_RP_ID WEBAUTHN_RP_NAME WEBAUTHN_ORIGINS'],
  ['Sign-in: Google and Facebook', 'A provider without its keys is off.', 'GOOGLE_CLIENT_ID GOOGLE_CLIENT_SECRET FACEBOOK_APP_ID FACEBOOK_APP_SECRET OAUTH_REDIRECT_URIS'],
  ['Single sign-on for other apps', 'Off until SSO_ISSUER and SSO_SIGNING_KEYS are set.', 'SSO_ISSUER SSO_SIGNING_KEYS SSO_CODE_TTL_SECONDS SSO_ID_TOKEN_TTL SSO_DIRECT_API_ACCESS'],
  ['Sessions and locations', '', 'SESSION_CACHE_TTL_MS SESSION_RETENTION_DAYS GEOIP_PROVIDER IPINFO_TOKEN'],
  ['Email', 'outbox keeps messages on this computer (npm run dev:inbox).', 'EMAIL_PROVIDER EMAIL_FROM EMAIL_BRAND_NAME EMAIL_BRAND_COLOR EMAIL_LOGO_URL RESEND_API_KEY SENDGRID_API_KEY'],
  ['Text messages', 'outbox keeps messages on this computer (npm run dev:inbox).', 'SMS_PROVIDERS SMS_ALLOWED_COUNTRIES SEMAPHORE_API_KEY SEMAPHORE_SENDER_NAME TWILIO_ACCOUNT_SID TWILIO_AUTH_TOKEN TWILIO_FROM'],
  ['Notifications', '', 'NOTIFICATIONS_STORE_CONTENT NOTIFICATIONS_RETRY_INTERVAL_MS NOTIFICATIONS_MAX_ATTEMPTS NOTIFICATIONS_RETENTION_DAYS'],
  ['Queue for emails and texts (Redis)', 'Optional. Empty REDIS_URL sends without a queue. See docs/build/queue.md.', 'REDIS_URL REDIS_KEY_PREFIX REDIS_ALLOW_INSECURE NOTIFICATIONS_WORKER NOTIFICATIONS_CONCURRENCY NOTIFICATIONS_EMAIL_PER_SECOND NOTIFICATIONS_SMS_PER_SECOND'],
  ['Protection between the web server and the API', 'Use required for both in production.', 'RESPONSE_ENCRYPTION REQUEST_SIGNING REQUEST_SIGNING_KEYS THROTTLE_TTL_MS THROTTLE_LIMIT AUTH_THROTTLE_LIMIT POLICY_CACHE_TTL_MS'],
  ['Audit, logs and metrics', '', 'AUDIT_LOG_ENABLED AUDIT_LOG_STDOUT AUDIT_LOG_RETENTION_DAYS AUDIT_TRAIL_RETENTION_DAYS LOG_FILE_ENABLED LOG_DIR LOG_FILE_MAX_MB LOG_FILE_RETENTION_DAYS LOG_FILE_MAX_TOTAL_MB METRICS_ENABLED METRICS_TOKEN'],
  ['System console and restarts', 'Change settings and restart servers from the app.', 'SYSTEM_CONSOLE_ENABLED CONFIG_MASTER_KEY SYSTEM_CONSOLE_IP_ALLOWLIST SYSTEM_CONFIG_APPROVALS SYSTEM_CONFIG_SAFE_MODE RESTART_SUPERVISED SYSTEM_DRAIN_TIMEOUT_MS SYSTEM_HEARTBEAT_MS SYSTEM_ROLLING_TIMEOUT_MS'],
  ['Planned activities', '', 'SCHEDULE_DEFAULT_TIMEZONE SCHEDULER_ENABLED SCHEDULER_TICK_MS SCHEDULER_LEASE_SECONDS SCHEDULE_MISSED_GRACE_MINUTES'],
];

const WEB = [
  ['App', 'Where the web app is opened from.', 'NUXT_APP_ORIGINS NUXT_TRUST_PROXY NUXT_FORWARD_CLIENT_IP'],
  ['API connection', 'Must match the API .env.', 'NUXT_API_BASE_URL NUXT_API_RESPONSE_ENCRYPTION NUXT_API_SIGNING_KEY_ID NUXT_API_SIGNING_KEY NUXT_UPSTREAM_TIMEOUT_MS'],
  ['Sign-in session', '', 'NUXT_SESSION_PASSWORD NUXT_SESSION_COOKIE_SECURE NUXT_SESSION_MAX_AGE_SECONDS NUXT_REFRESH_GRACE_SECONDS'],
  ['Encryption key rotation', '', 'NUXT_RESPONSE_KEY_ROTATION_SECONDS NUXT_RPC_KEY_ROTATION_SECONDS'],
  ['Bot check and limits', 'Cloudflare Turnstile keys; the ones in the example always pass.', 'NUXT_PUBLIC_TURNSTILE_SITE_KEY NUXT_TURNSTILE_SECRET_KEY NUXT_TURNSTILE_EXPECTED_HOSTNAME NUXT_TURNSTILE_EXPECTED_ACTION NUXT_RATE_LIMIT_PER_MINUTE NUXT_LOGIN_RATE_LIMIT_PER_MINUTE'],
  ['Logs', 'Errors and warnings of this server, as JSON lines in logs/web-DATE.N.log (docs/build/logs.md in the repository root).', 'NUXT_LOG_FILE_ENABLED NUXT_LOG_DIR NUXT_LOG_FILE_MAX_MB NUXT_LOG_FILE_RETENTION_DAYS NUXT_LOG_FILE_MAX_TOTAL_MB NUXT_LOG_TIME_ZONE'],
  ['Development and tests', '', 'API_SPEC_URL E2E_ADMIN_EMAIL E2E_ADMIN_PASSWORD'],
];

const TARGETS = [
  ['api-boilerplate/.env.example', API],
  ['api-boilerplate/.env', API],
  ['web-boilerplate/.env.example', WEB],
  ['web-boilerplate/.env', WEB],
];

const SETTING = /^(#\s*)?([A-Z][A-Z0-9_]*)=(.*)$/;
const BANNER = /^#\s*[-=]{3,}/;

/** Reads the settings with the comment above each one. An uncommented line wins over a commented one. */
function parse(text) {
  const settings = new Map();
  let comment = [];
  for (const line of text.split(/\r?\n/)) {
    const match = SETTING.exec(line);
    if (match) {
      const [, hash, key, value] = match;
      const known = settings.get(key);
      if (!known || (known.off && !hash)) settings.set(key, { key, value, off: !!hash, comment: comment.length ? comment : (known?.comment ?? []) });
      comment = [];
    } else if (BANNER.test(line) || line.trim() === '') {
      comment = [];
    } else if (line.startsWith('#')) {
      comment.push(line);
    }
  }
  return settings;
}

function write(settings, sections, isExample) {
  const placed = new Set(sections.flatMap(([, , keys]) => keys.split(' ')));
  const other = [...settings.keys()].filter((key) => !placed.has(key));
  const groups = [...sections.map(([title, note, keys]) => [title, note, keys.split(' ')]), ...(other.length ? [['Other', '', other]] : [])];
  const blocks = groups.map(([title, note, keys]) => {
    const present = keys.filter((key) => settings.has(key)).map((key) => settings.get(key));
    if (present.length === 0) return null;
    const lines = [`# ${'='.repeat(78)}`, `# ${title}`, ...(note ? [`# ${note}`] : []), `# ${'='.repeat(78)}`];
    // The example explains each setting; your own file stays short, with unset options kept as commented lines.
    for (const setting of present) {
      if (isExample) lines.push(...setting.comment);
      lines.push(`${setting.off ? '# ' : ''}${setting.key}=${setting.value}`);
    }
    return lines.join('\n');
  });
  return { text: `${blocks.filter(Boolean).join('\n\n')}\n`, other };
}

let problems = 0;
for (const [file, sections] of TARGETS) {
  const path = join(root, file);
  if (!existsSync(path)) continue;
  const before = readFileSync(path, 'utf8');
  const example = file.endsWith('.example');
  const settings = parse(before);
  if (!example) {
    // Options you have not set yet show up as commented lines, so you can see where they go.
    const examplePath = join(root, `${file}.example`);
    if (existsSync(examplePath)) for (const [key, value] of parse(readFileSync(examplePath, 'utf8'))) if (!settings.has(key)) settings.set(key, { ...value, value: '', off: true, comment: [] });
  }
  const { text, other } = write(settings, sections, example);
  const after = before.includes('\r\n') ? text.replaceAll('\n', '\r\n') : text;
  const changed = after !== before;
  if (other.length) console.warn(`${file}: no section yet for ${other.join(', ')}`);
  if (check) {
    if (changed || other.length) problems += 1;
    console.log(`${file}: ${changed ? 'out of order, run node scripts/env-organize.mjs' : 'in order'}`);
  } else if (changed) {
    writeFileSync(path, after);
    console.log(`${file}: organized`);
  } else {
    console.log(`${file}: already in order`);
  }
}
if (check && problems > 0) process.exit(1);
