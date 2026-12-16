import { loadEnv, type Env } from '../config/env.js';
import { ENTITIES, migrationsGlob, typeOrmOptions } from './typeorm-options.js';

const config = (overrides: Record<string, string> = {}): Env =>
  loadEnv({
    DB_USERNAME: 'app',
    DB_PASSWORD: 'secret',
    DB_NAME: 'app',
    JWT_ACCESS_SECRET: 'x'.repeat(32),
    MFA_ENCRYPTION_KEY: 'y'.repeat(32),
    OTP_PEPPER: 'z'.repeat(32),
    ...overrides,
  });

describe('typeOrmOptions', () => {
  it.each(['postgres', 'mysql', 'mssql'] as const)('never synchronizes the %s schema', (type) => {
    const options = typeOrmOptions(config({ DB_TYPE: type }));
    expect(options).toMatchObject({
      type,
      synchronize: false,
      migrationsTableName: 'schema_migrations',
      migrationsTransactionMode: 'each',
      database: 'app',
    });
    expect(options.entities).toBe(ENTITIES);
    expect(options.migrations).toEqual([migrationsGlob(type)]);
  });

  it('logs only errors unless DB_LOGGING is on', () => {
    expect(typeOrmOptions(config()).logging).toEqual(['error']);
    expect(typeOrmOptions(config({ DB_LOGGING: 'true' })).logging).toEqual(['query', 'error', 'warn']);
  });

  it('overrides the database name', () => {
    expect(typeOrmOptions(config(), { database: 'master' }).database).toBe('master');
  });

  it('configures postgres TLS and timeouts', () => {
    expect(typeOrmOptions(config())).toMatchObject({ ssl: false, poolSize: 10 });
    const tls = typeOrmOptions(config({ DB_SSL: 'true' }));
    expect(tls).toMatchObject({ ssl: { rejectUnauthorized: true }, extra: { statement_timeout: 30_000 } });
  });

  it('configures mysql for utf8mb4 and UTC', () => {
    expect(typeOrmOptions(config({ DB_TYPE: 'mysql' }))).toMatchObject({ charset: 'utf8mb4_unicode_ci', timezone: 'Z', ssl: undefined });
    expect(typeOrmOptions(config({ DB_TYPE: 'mysql', DB_SSL: 'true', DB_SSL_REJECT_UNAUTHORIZED: 'false' }))).toMatchObject({
      ssl: { rejectUnauthorized: false },
    });
  });

  it('configures mssql encryption, UTC and the pool', () => {
    expect(typeOrmOptions(config({ DB_TYPE: 'mssql', DB_SSL: 'true', DB_POOL_SIZE: '7' }))).toMatchObject({
      options: { encrypt: true, trustServerCertificate: false, useUTC: true },
      pool: { max: 7 },
    });
    expect(typeOrmOptions(config({ DB_TYPE: 'mssql', DB_SSL_REJECT_UNAUTHORIZED: 'false' }))).toMatchObject({
      options: { encrypt: false, trustServerCertificate: true },
    });
  });
});

describe('ENTITIES', () => {
  it('registers every table once', () => {
    expect(new Set(ENTITIES).size).toBe(ENTITIES.length);
    expect(ENTITIES.map((e) => e.name)).toEqual(
      expect.arrayContaining(['UserEntity', 'RoleEntity', 'PolicyEntity', 'AuditTrailEntity', 'AuditLogEntity']),
    );
  });
});

describe('migrationsGlob', () => {
  it('uses forward slashes and a per-dialect folder', () => {
    const glob = migrationsGlob('mssql');
    expect(glob).not.toContain('\\');
    expect(glob).toMatch(/\/migrations\/mssql\/\*\.ts$/);
  });
});

describe('typeOrmOptions with read replicas', () => {
  const REPLICAS = 'r1.internal:6001,r2.internal:6002';
  const replicated = (overrides: Record<string, string> = {}) => config({ DB_READ_REPLICAS: REPLICAS, DB_PORT: '5000', ...overrides });
  type Replication = { master: Record<string, unknown>; slaves: Record<string, unknown>[]; defaultMode: string };
  const replicationOf = (options: unknown) => (options as { replication: Replication }).replication;

  it.each(['postgres', 'mysql', 'mssql'] as const)('has no replication unless replicas are set (%s)', (type) => {
    const options = typeOrmOptions(config({ DB_TYPE: type }));
    expect(options).not.toHaveProperty('replication');
  });

  it.each(['postgres', 'mysql', 'mssql'] as const)('builds master and slaves that default to the master on %s', (type) => {
    const env = replicated({ DB_TYPE: type });
    const { master, slaves, defaultMode } = replicationOf(typeOrmOptions(env));
    expect(defaultMode).toBe('master');
    expect(master).toMatchObject({ host: 'localhost', port: 5000, username: 'app', password: 'secret', database: 'app' });
    expect(slaves).toHaveLength(2);
    expect(slaves[0]).toMatchObject({ host: 'r1.internal', port: 6001, username: 'app', password: 'secret', database: 'app' });
    expect(slaves[1]).toMatchObject({ host: 'r2.internal', port: 6002 });
  });

  it.each(['postgres', 'mysql', 'mssql'] as const)('uses the replica credentials on %s', (type) => {
    const { master, slaves } = replicationOf(
      typeOrmOptions(replicated({ DB_TYPE: type, DB_REPLICA_USERNAME: 'reader', DB_REPLICA_PASSWORD: 'reader-pass' })),
    );
    expect(master).toMatchObject({ username: 'app', password: 'secret' });
    for (const slave of slaves) expect(slave).toMatchObject({ username: 'reader', password: 'reader-pass' });
  });

  it('keeps the database override on every node', () => {
    const { master, slaves } = replicationOf(typeOrmOptions(replicated(), { database: 'postgres' }));
    expect([master, ...slaves].map((node) => node.database)).toEqual(['postgres', 'postgres', 'postgres']);
  });

  it('ignores replicas for migrations and the CLI', () => {
    const options = typeOrmOptions(replicated(), { primaryOnly: true });
    expect(options).not.toHaveProperty('replication');
    expect(options).toMatchObject({ host: 'localhost', port: 5000 });
  });

  it('keeps the postgres TLS, pool, timeouts and application name', () => {
    const options = typeOrmOptions(replicated({ DB_SSL: 'true', DB_POOL_SIZE: '12' }));
    expect(options).toMatchObject({
      poolSize: 12,
      applicationName: 'api-boilerplate',
      extra: { statement_timeout: 30_000, idle_in_transaction_session_timeout: 60_000, connectionTimeoutMillis: 10_000 },
      maxQueryExecutionTime: 2000,
    });
    const { master, slaves } = replicationOf(options);
    for (const node of [master, ...slaves]) expect(node.ssl).toEqual({ rejectUnauthorized: true });
    expect(replicationOf(typeOrmOptions(replicated()))).toMatchObject({ master: { ssl: false } });
  });

  it('keeps the mysql charset, timezone and keep-alive and sizes replica pools', () => {
    const options = typeOrmOptions(replicated({ DB_TYPE: 'mysql', DB_POOL_SIZE: '12', DB_REPLICA_POOL_SIZE: '4', DB_SSL: 'true' }));
    expect(options).toMatchObject({
      charset: 'utf8mb4_unicode_ci',
      timezone: 'Z',
      poolSize: 12,
      ssl: { rejectUnauthorized: true },
      connectTimeout: 10_000,
      extra: { enableKeepAlive: true },
    });
    const { master, slaves } = replicationOf(options);
    expect(master).not.toHaveProperty('poolSize');
    for (const slave of slaves) expect(slave.poolSize).toBe(4);
  });

  it('sizes mysql replica pools like the primary by default', () => {
    expect(replicationOf(typeOrmOptions(replicated({ DB_TYPE: 'mysql', DB_POOL_SIZE: '9' }))).slaves[0]).toMatchObject({ poolSize: 9 });
  });

  it('keeps the mssql options, pool and timeouts', () => {
    const options = typeOrmOptions(replicated({ DB_TYPE: 'mssql', DB_SSL: 'true', DB_POOL_SIZE: '7' }));
    expect(options).toMatchObject({
      options: { encrypt: true, useUTC: true, appName: 'api-boilerplate' },
      pool: { max: 7, acquireTimeoutMillis: 10_000 },
      connectionTimeout: 10_000,
      requestTimeout: 30_000,
    });
  });
});
