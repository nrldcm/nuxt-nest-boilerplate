import { API_SECRET_KEYS } from './boot-config.js';
import { candidateEnv, displayValue, normalizeValue, validateApiEnvironment, validateOverrides, validateWebValue } from './config-env.js';
import { findKey } from './config-registry.js';

const BASE: NodeJS.ProcessEnv = {
  NODE_ENV: 'test',
  DB_USERNAME: 'u',
  DB_PASSWORD: 'p',
  DB_NAME: 'db',
  JWT_ACCESS_SECRET: 'j'.repeat(40),
  MFA_ENCRYPTION_KEY: 'm'.repeat(40),
  OTP_PEPPER: 'o'.repeat(40),
};
const PRODUCTION: NodeJS.ProcessEnv = { ...BASE, NODE_ENV: 'production', JWT_ACCESS_SECRET: 'Zq8vK2mXw9Lp4RtYc7Nb1HdFg5JsAe3U', MFA_ENCRYPTION_KEY: 'Yt6uI0oPa8SdFg2HjKl5ZxCv9BnMq4We', OTP_PEPPER: 'Rt5yU8iOp2AsDf6GhJk0LzXc3VbNm7Qw' };

const normalize = (key: string, value: unknown) => normalizeValue(findKey('api', key)!, value);

describe('normalizeValue', () => {
  it.each([
    ['LOGIN_MAX_ATTEMPTS', ' 07 ', '7'],
    ['LOG_JSON', 'YES', 'true'],
    ['LOG_JSON', 'off', 'false'],
    ['CORS_ORIGINS', ' https://a.example , ,https://b.example ', 'https://a.example,https://b.example'],
    ['CORS_ORIGINS', '', ''],
    ['MFA_ISSUER', '  Acme  ', 'Acme'],
    ['EMAIL_PROVIDER', 'outbox', 'outbox'],
    ['WEB_BASE_URL', 'https://app.example.com', 'https://app.example.com'],
  ])('accepts %s = %j as %j', (key, raw, expected) => {
    expect(normalize(key, raw)).toEqual({ value: expected });
  });

  it.each([
    ['LOGIN_MAX_ATTEMPTS', 'five', 'must be a whole number'],
    ['LOGIN_MAX_ATTEMPTS', '1.5', 'must be a whole number'],
    ['LOG_JSON', 'maybe', 'must be true or false'],
    ['EMAIL_PROVIDER', 'pigeon', 'must be one of resend, sendgrid, outbox'],
    ['WEB_BASE_URL', 'ftp://x.example', 'must be an http(s) URL'],
    ['MFA_ISSUER', '', 'must not be empty; remove the override to fall back to the environment'],
    ['MFA_ISSUER', 'a\nb', 'must not contain control characters'],
    ['MFA_ISSUER', 'a\u0000b', 'must not contain control characters'],
    ['MFA_ISSUER', 'x'.repeat(5000), 'is too long'],
    ['MFA_ISSUER', 12, 'must be a string'],
    ['MFA_ISSUER', null, 'must be a string'],
  ])('refuses %s = %j', (key, raw, message) => {
    expect(normalize(key, raw)).toEqual({ message });
  });

  it('keeps a secret exactly as typed', () => {
    expect(normalize('METRICS_TOKEN', '  spaced secret value  ')).toEqual({ value: '  spaced secret value  ' });
  });
});

describe('validateApiEnvironment', () => {
  it('accepts a valid environment', () => {
    expect(validateApiEnvironment(BASE, API_SECRET_KEYS)).toEqual([]);
  });

  it('names the key that is wrong', () => {
    expect(validateApiEnvironment({ ...BASE, LOGIN_MAX_ATTEMPTS: '0' }, API_SECRET_KEYS)).toEqual([expect.objectContaining({ key: 'LOGIN_MAX_ATTEMPTS' })]);
  });

  it('applies the production rules', () => {
    expect(validateApiEnvironment(PRODUCTION, API_SECRET_KEYS)).toEqual([]);
    expect(validateApiEnvironment({ ...PRODUCTION, METRICS_TOKEN: 'change-me-change-me-change-me' }, API_SECRET_KEYS)).toEqual([{ key: 'METRICS_TOKEN', message: 'replace the placeholder with a random secret (openssl rand -base64 48)' }]);
    expect(validateApiEnvironment({ ...PRODUCTION, OTP_PEPPER: 'replace-me-with-something-random-and-long' }, API_SECRET_KEYS)[0]?.key).toBe('OTP_PEPPER');
  });

  it('never lets the one-time-code limits be turned off in production', () => {
    expect(validateApiEnvironment({ ...BASE, OTP_LIMITS_ENABLED: 'false' }, API_SECRET_KEYS)).toEqual([]);
    expect(validateApiEnvironment({ ...PRODUCTION, OTP_LIMITS_ENABLED: 'false' }, API_SECRET_KEYS)).toEqual([{ key: 'OTP_LIMITS_ENABLED', message: 'must stay on in production' }]);
  });

  it('never repeats a secret value in a message, whichever key it was typed in', () => {
    const secret = 'Sup3r-Secret-Value-That-Must-Not-Leak';
    for (const candidate of [{ ...BASE, METRICS_TOKEN: secret.slice(0, 8) }, { ...BASE, EMAIL_PROVIDER: secret }, { ...BASE, ACCESS_TOKEN_TTL: secret, TWILIO_AUTH_TOKEN: secret }, { ...BASE, SMS_PROVIDERS: 'twilio', TWILIO_AUTH_TOKEN: secret }]) {
      const violations = validateApiEnvironment(candidate, API_SECRET_KEYS);
      expect(violations.length).toBeGreaterThan(0);
      expect(JSON.stringify(violations)).not.toContain(secret);
    }
  });

  it('replaces an unexpected message about a secret with a generic one', () => {
    const [violation] = validateApiEnvironment({ ...BASE, MFA_ENCRYPTION_KEY: '' }, API_SECRET_KEYS);
    expect(violation?.key).toBe('MFA_ENCRYPTION_KEY');
    expect(violation?.message).toBe('must be at least 32 characters (openssl rand -base64 48)');
  });

  it('refuses a console without its master key', () => {
    expect(validateApiEnvironment({ ...BASE, SYSTEM_CONSOLE_ENABLED: 'true' }, API_SECRET_KEYS)).toEqual([{ key: 'CONFIG_MASTER_KEY', message: 'required when SYSTEM_CONSOLE_ENABLED=true' }]);
  });
});

describe('validateOverrides', () => {
  it('layers overrides over the real environment', () => {
    expect(candidateEnv(new Map([['LOGIN_MAX_ATTEMPTS', '9']])).LOGIN_MAX_ATTEMPTS).toBe('9');
  });

  it('checks web values key by key and hides a secret', () => {
    expect(validateOverrides('web', new Map([['upstreamTimeoutMs', '5']]), API_SECRET_KEYS)).toEqual([expect.objectContaining({ key: 'upstreamTimeoutMs' })]);
    expect(validateWebValue('upstreamTimeoutMs', '15000')).toBeNull();
    expect(validateWebValue('appOrigins', 'javascript:alert(1)')?.key).toBe('appOrigins');
    expect(validateWebValue('turnstileSecretKey', '')?.message).toBe('does not meet the requirements for this secret');
  });
});

describe('displayValue', () => {
  it('writes parsed values the way they are typed', () => {
    expect(displayValue(true)).toBe('true');
    expect(displayValue(15)).toBe('15');
    expect(displayValue(['a', 'b'])).toBe('a,b');
    expect(displayValue([{ host: 'h', port: 5 }])).toBe('h:5');
    expect(displayValue(undefined)).toBeNull();
    expect(displayValue({})).toBeNull();
  });
});
