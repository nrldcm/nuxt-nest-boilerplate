import { loadEnv } from './env.js';
import { parseReplicaEndpoint } from './replica-env.js';

const base = {
  DB_USERNAME: 'app',
  DB_PASSWORD: 'Qm4xT9vLzB2n',
  DB_NAME: 'app',
  JWT_ACCESS_SECRET: 'x'.repeat(32),
  MFA_ENCRYPTION_KEY: 'y'.repeat(32),
  OTP_PEPPER: 'z'.repeat(32),
};

describe('parseReplicaEndpoint', () => {
  it.each([
    ['replica.internal:5432', { host: 'replica.internal', port: 5432 }],
    ['10.0.0.7:1433', { host: '10.0.0.7', port: 1433 }],
    ['[::1]:3306', { host: '::1', port: 3306 }],
    ['db_replica-1:1', { host: 'db_replica-1', port: 1 }],
    ['ag-listener.corp.example:65535', { host: 'ag-listener.corp.example', port: 65535 }],
  ])('accepts %s', (value, expected) => {
    expect(parseReplicaEndpoint(value)).toEqual(expected);
  });

  it.each(['', 'host', ':5432', 'host:', 'host:0', 'host:65536', 'host:12ab', 'host:-1', 'ho st:5432', 'a..b:5432', '-bad:5432', 'host:5432:1', '[::1]', 'http://host:5432', 'host/path:5432'])(
    'rejects "%s"',
    (value) => {
      expect(parseReplicaEndpoint(value)).toBeUndefined();
    },
  );
});

describe('replica environment', () => {
  it('defaults to no replicas', () => {
    const env = loadEnv(base);
    expect(env.DB_READ_REPLICAS).toEqual([]);
    expect(env.DB_REPLICA_USERNAME).toBeUndefined();
    expect(env.DB_REPLICA_PASSWORD).toBeUndefined();
    expect(env.DB_REPLICA_POOL_SIZE).toBeUndefined();
  });

  it('parses a comma-separated list and ignores blanks', () => {
    expect(loadEnv({ ...base, DB_READ_REPLICAS: ' r1:5432 , ,r2.internal:5433,' }).DB_READ_REPLICAS).toEqual([
      { host: 'r1', port: 5432 },
      { host: 'r2.internal', port: 5433 },
    ]);
  });

  it('reads the optional credentials and pool size', () => {
    const env = loadEnv({ ...base, DB_READ_REPLICAS: 'r1:5432', DB_REPLICA_USERNAME: 'reader', DB_REPLICA_PASSWORD: 'reader-pass', DB_REPLICA_POOL_SIZE: '4' });
    expect(env).toMatchObject({ DB_REPLICA_USERNAME: 'reader', DB_REPLICA_PASSWORD: 'reader-pass', DB_REPLICA_POOL_SIZE: 4 });
  });

  it.each(['r1', 'r1:99999', 'r1:5432,r2', 'r1:5432,r1:5432', 'r1:abc'])('rejects DB_READ_REPLICAS=%s', (value) => {
    expect(() => loadEnv({ ...base, DB_READ_REPLICAS: value })).toThrow(/DB_READ_REPLICAS/);
  });

  it('rejects an invalid replica pool size', () => {
    expect(() => loadEnv({ ...base, DB_REPLICA_POOL_SIZE: '0' })).toThrow(/DB_REPLICA_POOL_SIZE/);
  });

  describe('in production', () => {
    const production = {
      ...base,
      NODE_ENV: 'production',
      JWT_ACCESS_SECRET: 'a-real-random-secret-with-enough-length-0123',
      MFA_ENCRYPTION_KEY: 'another-real-random-secret-with-length-01',
      OTP_PEPPER: 'a-third-real-random-secret-with-length-0123',
      METRICS_TOKEN: 'a-real-metrics-token-0123456789',
    };

    it('accepts a real replica password', () => {
      expect(loadEnv({ ...production, DB_READ_REPLICAS: 'r1:5432', DB_REPLICA_PASSWORD: 'k3J9xQ2mWv8pLr4T' }).DB_REPLICA_PASSWORD).toBe('k3J9xQ2mWv8pLr4T');
    });

    it.each(['change-me-replica', 'replace-me', 'password123', 'not-for-production'])('refuses the placeholder replica password %s', (password) => {
      expect(() => loadEnv({ ...production, DB_READ_REPLICAS: 'r1:5432', DB_REPLICA_PASSWORD: password })).toThrow(/DB_REPLICA_PASSWORD/);
    });
  });

  it('does not police the replica password outside production', () => {
    expect(loadEnv({ ...base, DB_READ_REPLICAS: 'r1:5432', DB_REPLICA_PASSWORD: 'change-me' }).DB_REPLICA_PASSWORD).toBe('change-me');
  });
});
