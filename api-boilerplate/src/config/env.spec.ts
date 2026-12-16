import { env, loadEnv, resetEnvCache } from './env.js';

const SECRET = 'x'.repeat(32);
const base = {
  DB_USERNAME: 'app',
  DB_PASSWORD: 'Qm4xT9vLzB2n',
  DB_NAME: 'app',
  JWT_ACCESS_SECRET: SECRET,
  MFA_ENCRYPTION_KEY: SECRET,
  OTP_PEPPER: SECRET,
};

function errorOf(source: Record<string, string | undefined>): string {
  try {
    loadEnv(source);
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('expected loadEnv to throw');
}

describe('loadEnv', () => {
  it('applies defaults', () => {
    const config = loadEnv(base);
    expect(config).toMatchObject({
      NODE_ENV: 'development',
      HOST: '0.0.0.0',
      PORT: 3000,
      TRUST_PROXY: 0,
      CORS_ORIGINS: [],
      BODY_LIMIT: '100kb',
      DB_TYPE: 'postgres',
      DB_HOST: 'localhost',
      DB_PORT: 5432,
      DB_SSL: false,
      DB_SSL_REJECT_UNAUTHORIZED: true,
      DB_POOL_SIZE: 10,
      DB_MIGRATIONS_RUN: false,
      ACCESS_TOKEN_TTL: '15m',
      REFRESH_TOKEN_TTL: '7d',
      REFRESH_TOKEN_ABSOLUTE_TTL: '30d',
      PASSWORD_HASH_LOG_N: 17,
      LOGIN_MAX_ATTEMPTS: 5,
      LOGIN_LOCKOUT_MINUTES: 15,
      THROTTLE_LIMIT: 120,
      AUTH_THROTTLE_LIMIT: 10,
      POLICY_CACHE_TTL_MS: 5000,
      AUDIT_LOG_ENABLED: true,
      AUDIT_LOG_STDOUT: true,
      AUDIT_LOG_RETENTION_DAYS: 90,
      AUDIT_TRAIL_RETENTION_DAYS: 365,
      METRICS_ENABLED: true,
      SWAGGER_ENABLED: true,
      LOG_JSON: false,
      RESPONSE_ENCRYPTION: 'optional',
    });
    expect(config.METRICS_TOKEN).toBeUndefined();
  });

  it('accepts only known response encryption modes', () => {
    for (const mode of ['off', 'optional', 'required']) expect(loadEnv({ ...base, RESPONSE_ENCRYPTION: mode }).RESPONSE_ENCRYPTION).toBe(mode);
    expect(() => loadEnv({ ...base, RESPONSE_ENCRYPTION: 'always' })).toThrow('RESPONSE_ENCRYPTION');
  });

  it.each([
    ['postgres', 5432],
    ['mysql', 3306],
    ['mssql', 1433],
  ])('defaults the %s port to %i', (type, port) => {
    expect(loadEnv({ ...base, DB_TYPE: type }).DB_PORT).toBe(port);
  });

  it('keeps an explicit port', () => {
    expect(loadEnv({ ...base, DB_TYPE: 'mssql', DB_PORT: '14330' }).DB_PORT).toBe(14330);
  });

  it('rejects unsupported databases', () => {
    expect(errorOf({ ...base, DB_TYPE: 'sqlite' })).toContain('DB_TYPE');
  });

  it('splits and trims CORS origins', () => {
    expect(loadEnv({ ...base, CORS_ORIGINS: ' https://a.example , ,https://b.example ' }).CORS_ORIGINS).toEqual([
      'https://a.example',
      'https://b.example',
    ]);
  });

  it.each([
    ['true', true],
    ['1', true],
    ['yes', true],
    ['false', false],
    ['0', false],
    ['no', false],
  ])('parses boolean %j', (raw, expected) => {
    expect(loadEnv({ ...base, DB_SSL: raw }).DB_SSL).toBe(expected);
  });

  it('rejects ambiguous booleans', () => {
    expect(errorOf({ ...base, DB_SSL: 'maybe' })).toContain('DB_SSL');
  });

  it('turns Swagger off and JSON logs on in production by default', () => {
    const config = loadEnv({ ...base, NODE_ENV: 'production' });
    expect(config.SWAGGER_ENABLED).toBe(false);
    expect(config.LOG_JSON).toBe(true);
  });

  it('lets the code limits be switched off for local testing, never in production', () => {
    expect(loadEnv(base).OTP_LIMITS_ENABLED).toBe(true);
    expect(loadEnv({ ...base, OTP_LIMITS_ENABLED: 'false' }).OTP_LIMITS_ENABLED).toBe(false);
    expect(errorOf({ ...base, NODE_ENV: 'production', OTP_LIMITS_ENABLED: 'false' })).toContain('OTP_LIMITS_ENABLED');
  });

  it('refuses the passwords published in .env.example, and stored codes, in production only', () => {
    for (const extra of [{ SEED_ADMIN_PASSWORD: 'Change-Me-Str0ng!Pass' }, { SEED_DEV_PASSWORD: 'change-me-please' }, { DB_PASSWORD: 'app_dev_password' }, { NOTIFICATIONS_STORE_CONTENT: 'true' }]) {
      expect(() => loadEnv({ ...base, ...extra })).not.toThrow();
      expect(errorOf({ ...base, NODE_ENV: 'production', ...extra })).toContain(Object.keys(extra)[0]);
    }
  });

  it('honours explicit Swagger and log settings in production', () => {
    const config = loadEnv({ ...base, NODE_ENV: 'production', SWAGGER_ENABLED: 'true', LOG_JSON: 'false' });
    expect(config.SWAGGER_ENABLED).toBe(true);
    expect(config.LOG_JSON).toBe(false);
  });

  it.each(['JWT_ACCESS_SECRET', 'MFA_ENCRYPTION_KEY'])('requires a 32-character %s', (name) => {
    expect(errorOf({ ...base, [name]: 'x'.repeat(31) })).toContain(`${name}: must be at least 32 characters`);
    expect(errorOf({ ...base, [name]: undefined })).toContain(name);
  });

  it.each([
    ['JWT_ACCESS_SECRET', 'change-me-to-a-random-secret-of-at-least-32-characters'],
    ['MFA_ENCRYPTION_KEY', 'change-me-to-another-random-secret-of-32-plus-chars'],
    ['JWT_ACCESS_SECRET', 'test-access-secret-not-for-production-0123456789'],
    ['METRICS_TOKEN', 'change-me-at-least-16-chars'],
  ])('refuses the placeholder %s in production', (name, value) => {
    expect(errorOf({ ...base, NODE_ENV: 'production', [name]: value })).toContain(`${name}: replace the placeholder`);
    expect(() => loadEnv({ ...base, NODE_ENV: 'development', [name]: value })).not.toThrow();
  });

  it.each(['DB_USERNAME', 'DB_PASSWORD', 'DB_NAME'])('requires %s', (name) => {
    expect(errorOf({ ...base, [name]: undefined })).toContain(name);
  });

  it.each(['app;drop', 'my-db', 'app db', ''])('rejects the database name %j', (name) => {
    expect(errorOf({ ...base, DB_NAME: name })).toContain('DB_NAME');
  });

  it('requires a 16-character metrics token when set', () => {
    expect(errorOf({ ...base, METRICS_TOKEN: 'short' })).toContain('METRICS_TOKEN: must be at least 16 characters');
    expect(loadEnv({ ...base, METRICS_TOKEN: 't'.repeat(16) }).METRICS_TOKEN).toBe('t'.repeat(16));
  });

  it.each(['15', '15 m', '1w', 'abc'])('rejects the duration %j', (ttl) => {
    expect(errorOf({ ...base, ACCESS_TOKEN_TTL: ttl })).toContain('ACCESS_TOKEN_TTL');
  });

  it.each([
    ['PORT', '0'],
    ['PORT', '70000'],
    ['PASSWORD_HASH_LOG_N', '9'],
    ['PASSWORD_HASH_LOG_N', '23'],
    ['THROTTLE_TTL_MS', '999'],
    ['DB_POOL_SIZE', '0'],
    ['AUDIT_LOG_RETENTION_DAYS', '-1'],
    ['AUDIT_LOG_RETENTION_DAYS', '30'],
    ['AUDIT_LOG_RETENTION_DAYS', '89'],
    ['AUDIT_LOG_RETENTION_DAYS', '3651'],
    ['AUDIT_TRAIL_RETENTION_DAYS', '1'],
    ['AUDIT_TRAIL_RETENTION_DAYS', '89'],
    ['AUDIT_TRAIL_RETENTION_DAYS', '5000'],
    ['TRUST_PROXY', '11'],
  ])('rejects %s=%s', (name, value) => {
    expect(errorOf({ ...base, [name]: value })).toContain(name);
  });

  it.each([
    ['0', 0],
    ['90', 90],
    ['3650', 3650],
  ])('accepts retention of %s days (0 keeps it forever)', (value, days) => {
    expect(loadEnv({ ...base, AUDIT_LOG_RETENTION_DAYS: value, AUDIT_TRAIL_RETENTION_DAYS: value })).toMatchObject({ AUDIT_LOG_RETENTION_DAYS: days, AUDIT_TRAIL_RETENTION_DAYS: days });
  });

  describe('request signing', () => {
    const key = `k1:${Buffer.alloc(32, 7).toString('base64url')}`;

    it('is off by default with no keys', () => {
      expect(loadEnv(base)).toMatchObject({ REQUEST_SIGNING: 'off', REQUEST_SIGNING_KEYS: [] });
    });

    it('parses the key list', () => {
      const config = loadEnv({ ...base, REQUEST_SIGNING: 'required', REQUEST_SIGNING_KEYS: `${key},k2:${Buffer.alloc(48, 1).toString('base64url')}` });
      expect(config.REQUEST_SIGNING_KEYS.map((k) => [k.kid, k.secret.length])).toEqual([['k1', 32], ['k2', 48]]);
    });

    it('requires a key in required mode', () => {
      expect(errorOf({ ...base, REQUEST_SIGNING: 'required' })).toContain('REQUEST_SIGNING_KEYS');
    });

    it('accepts only known modes', () => {
      expect(() => loadEnv({ ...base, REQUEST_SIGNING: 'optional' })).toThrow('REQUEST_SIGNING');
    });

    it('rejects malformed or short keys even when signing is off', () => {
      expect(errorOf({ ...base, REQUEST_SIGNING_KEYS: 'k1:short' })).toContain('at least 32 bytes');
      expect(errorOf({ ...base, REQUEST_SIGNING_KEYS: 'nokey' })).toContain('REQUEST_SIGNING_KEYS');
    });

    it('refuses placeholder secrets in production only', () => {
      const placeholder = `k1:change-me-${'a'.repeat(40)}`;
      expect(loadEnv({ ...base, REQUEST_SIGNING_KEYS: placeholder }).REQUEST_SIGNING_KEYS).toHaveLength(1);
      expect(errorOf({ ...base, NODE_ENV: 'production', METRICS_TOKEN: 'x'.repeat(20), REQUEST_SIGNING_KEYS: placeholder })).toContain('REQUEST_SIGNING_KEYS');
      expect(loadEnv({ ...base, NODE_ENV: 'production', REQUEST_SIGNING_KEYS: key }).REQUEST_SIGNING_KEYS).toHaveLength(1);
    });
  });

  it('rejects an invalid seed admin email', () => {
    expect(errorOf({ ...base, SEED_ADMIN_EMAIL: 'not-an-email' })).toContain('SEED_ADMIN_EMAIL');
  });

  it('lists every problem at once', () => {
    const message = errorOf({ DB_NAME: 'app' });
    for (const name of ['DB_USERNAME', 'DB_PASSWORD', 'JWT_ACCESS_SECRET', 'MFA_ENCRYPTION_KEY']) expect(message).toContain(name);
  });
});

describe('active sessions settings', () => {
  it('defaults to no location lookup, a 5 s cache and 30 days of history', () => {
    expect(loadEnv(base)).toMatchObject({ GEOIP_PROVIDER: 'none', SESSION_CACHE_TTL_MS: 5000, SESSION_RETENTION_DAYS: 30 });
  });

  it('needs a token for ipinfo, and only then', () => {
    expect(errorOf({ ...base, GEOIP_PROVIDER: 'ipinfo' })).toContain('IPINFO_TOKEN');
    expect(loadEnv({ ...base, GEOIP_PROVIDER: 'ipinfo', IPINFO_TOKEN: 't' }).GEOIP_PROVIDER).toBe('ipinfo');
    expect(loadEnv({ ...base, GEOIP_PROVIDER: 'cloudflare' }).GEOIP_PROVIDER).toBe('cloudflare');
  });

  it.each([
    ['GEOIP_PROVIDER', 'maxmind'],
    ['SESSION_CACHE_TTL_MS', '30001'],
    ['SESSION_CACHE_TTL_MS', '-1'],
    ['SESSION_RETENTION_DAYS', '0'],
  ])('rejects %s=%s', (key, value) => {
    expect(errorOf({ ...base, [key]: value })).toContain(key);
  });

  it('allows turning the cache off', () => {
    expect(loadEnv({ ...base, SESSION_CACHE_TTL_MS: '0' }).SESSION_CACHE_TTL_MS).toBe(0);
  });
});

describe('log file settings', () => {
  it('has defaults: 10 MB parts, 14 days, 500 MB in total, in the logs folder', () => {
    expect(loadEnv(base)).toMatchObject({ LOG_DIR: 'logs', LOG_FILE_MAX_MB: 10, LOG_FILE_RETENTION_DAYS: 14, LOG_FILE_MAX_TOTAL_MB: 500 });
  });

  it('writes files in development and production, and not in tests unless asked', () => {
    expect(loadEnv(base).LOG_FILE_ENABLED).toBe(true);
    expect(loadEnv({ ...base, NODE_ENV: 'test' }).LOG_FILE_ENABLED).toBe(false);
    expect(loadEnv({ ...base, NODE_ENV: 'test', LOG_FILE_ENABLED: 'true' }).LOG_FILE_ENABLED).toBe(true);
    expect(loadEnv({ ...base, LOG_FILE_ENABLED: 'false' }).LOG_FILE_ENABLED).toBe(false);
  });

  it('accepts small parts for trying it out and refuses nonsense', () => {
    expect(loadEnv({ ...base, LOG_FILE_MAX_MB: '0.05' }).LOG_FILE_MAX_MB).toBe(0.05);
    expect(() => loadEnv({ ...base, LOG_FILE_MAX_MB: '0' })).toThrow('LOG_FILE_MAX_MB');
    expect(() => loadEnv({ ...base, LOG_FILE_RETENTION_DAYS: '-1' })).toThrow('LOG_FILE_RETENTION_DAYS');
    expect(() => loadEnv({ ...base, LOG_FILE_MAX_TOTAL_MB: 'lots' })).toThrow('LOG_FILE_MAX_TOTAL_MB');
    expect(() => loadEnv({ ...base, LOG_DIR: '' })).toThrow('LOG_DIR');
  });
});

describe('env', () => {
  const saved = { ...process.env };

  afterEach(() => {
    process.env = { ...saved };
    resetEnvCache();
  });

  it('caches until reset', () => {
    process.env = { ...saved, ...base, PORT: '4001' };
    resetEnvCache();
    expect(env().PORT).toBe(4001);
    process.env.PORT = '4002';
    expect(env().PORT).toBe(4001);
    resetEnvCache();
    expect(env().PORT).toBe(4002);
  });
});
