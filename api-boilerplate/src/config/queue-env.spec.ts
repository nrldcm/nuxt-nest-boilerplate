import { loadEnv } from './env.js';
import { isLocalHost, parseRedisUrl } from './queue-env.js';

const base = {
  DB_USERNAME: 'app',
  DB_PASSWORD: 'Qm4xT9vLzB2n',
  DB_NAME: 'app',
  JWT_ACCESS_SECRET: 'x'.repeat(32),
  MFA_ENCRYPTION_KEY: 'y'.repeat(32),
  OTP_PEPPER: 'z'.repeat(32),
};
const production = { ...base, NODE_ENV: 'production' };

function errorOf(source: Record<string, string | undefined>): string {
  try {
    loadEnv(source);
  } catch (error) {
    return (error as Error).message;
  }
  return '';
}

describe('queue settings', () => {
  it('works without Redis and has sensible defaults', () => {
    const config = loadEnv(base);
    expect(config).toMatchObject({
      REDIS_URL: '',
      REDIS_KEY_PREFIX: 'boilerplate',
      NOTIFICATIONS_WORKER: true,
      NOTIFICATIONS_CONCURRENCY: 5,
      NOTIFICATIONS_EMAIL_PER_SECOND: 10,
      NOTIFICATIONS_SMS_PER_SECOND: 5,
    });
  });

  it('accepts redis:// and rediss:// and refuses anything else', () => {
    expect(errorOf({ ...base, REDIS_URL: 'redis://:pw@127.0.0.1:56379' })).toBe('');
    expect(errorOf({ ...base, REDIS_URL: 'rediss://cache.example.com:6380' })).toBe('');
    expect(errorOf({ ...base, REDIS_URL: 'http://cache.example.com' })).toContain('REDIS_URL');
    expect(errorOf({ ...base, REDIS_URL: 'not a url' })).toContain('REDIS_URL');
  });

  it('refuses a remote Redis without a password or TLS in production, unless it is allowed', () => {
    expect(errorOf({ ...production, REDIS_URL: 'redis://cache.internal:6379' })).toContain('needs a password or TLS');
    expect(errorOf({ ...production, REDIS_URL: 'redis://cache.internal:6379', REDIS_ALLOW_INSECURE: 'true' })).toBe('');
    expect(errorOf({ ...production, REDIS_URL: 'redis://:Zk3pQw9xLm2v@cache.internal:6379' })).toBe('');
    expect(errorOf({ ...production, REDIS_URL: 'rediss://cache.internal:6380' })).toBe('');
  });

  it('accepts a Redis on this machine without a password in production', () => {
    expect(errorOf({ ...production, REDIS_URL: 'redis://127.0.0.1:6379' })).toBe('');
    expect(errorOf({ ...production, REDIS_URL: 'redis://localhost:6379' })).toBe('');
  });

  it('does not check the address outside production', () => {
    expect(errorOf({ ...base, REDIS_URL: 'redis://cache.internal:6379' })).toBe('');
  });

  it('refuses the development password of docker-compose.yml in production', () => {
    expect(errorOf({ ...production, REDIS_URL: 'redis://:redis_dev_password@127.0.0.1:56379' })).toContain('REDIS_URL');
  });

  it('reads the parts of an address', () => {
    expect(parseRedisUrl('redis://:pw@[::1]:6379/2')).toEqual({ host: '::1', tls: false, hasPassword: true });
    expect(parseRedisUrl('rediss://user@host')).toEqual({ host: 'host', tls: true, hasPassword: false });
    expect(isLocalHost('::1') && isLocalHost('127.0.0.5') && isLocalHost('localhost')).toBe(true);
    expect(isLocalHost('redis')).toBe(false);
  });
});
