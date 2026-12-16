import { join } from 'node:path';
import type { DataSourceOptions, LoggerOptions } from 'typeorm';
import { AuditLogEntity } from '../audit/entities/audit-log.entity.js';
import { AuditTrailEntity } from '../audit/entities/audit-trail.entity.js';
import { AUTH_STORE_ENTITIES } from '../auth/entities/auth-store.entities.js';
import { IDENTITY_ENTITIES } from '../auth/entities/identity.entities.js';
import type { Env } from '../config/env.js';
import { PolicyEntity } from '../policies/entities/policy.entity.js';
import { SCHEDULE_ENTITIES } from '../schedule/entities/index.js';
import { SYSTEM_ENTITIES } from '../system/entities/index.js';
import { PermissionEntity } from '../roles/entities/permission.entity.js';
import { RoleGrantEntity } from '../roles/entities/role-grant.entity.js';
import { RoleEntity } from '../roles/entities/role.entity.js';
import { SSO_ENTITIES } from '../sso/entities/index.js';
import { UserEntity } from '../users/entities/user.entity.js';

export const ENTITIES = [
  UserEntity,
  RoleEntity,
  PermissionEntity,
  RoleGrantEntity,
  PolicyEntity,
  AuditTrailEntity,
  AuditLogEntity,
  ...AUTH_STORE_ENTITIES,
  ...IDENTITY_ENTITIES,
  ...SYSTEM_ENTITIES,
  ...SCHEDULE_ENTITIES,
  ...SSO_ENTITIES,
];

const extension = import.meta.filename.endsWith('.ts') ? 'ts' : 'js';

export function migrationsGlob(dbType: Env['DB_TYPE']): string {
  return join(import.meta.dirname, 'migrations', dbType, `*.${extension}`).replaceAll('\\', '/');
}

interface Credentials {
  host: string;
  port: number;
  username: string;
  password: string;
  database: string;
}

/** The primary plus every replica; TypeORM ignores the top-level credentials once `replication` is set. */
function replicationNodes(env: Env, database: string) {
  const primary: Credentials = { host: env.DB_HOST, port: env.DB_PORT, username: env.DB_USERNAME, password: env.DB_PASSWORD, database };
  const username = env.DB_REPLICA_USERNAME ?? env.DB_USERNAME;
  const password = env.DB_REPLICA_PASSWORD ?? env.DB_PASSWORD;
  const replicas: Credentials[] = env.DB_READ_REPLICAS.map(({ host, port }) => ({ host, port, username, password, database }));
  return { primary, replicas };
}

export interface TypeOrmOverrides {
  database?: string;
  /** Ignore DB_READ_REPLICAS: migrations, seeding and the CLI always talk to the primary. */
  primaryOnly?: boolean;
}

export function typeOrmOptions(env: Env, overrides: TypeOrmOverrides = {}): DataSourceOptions {
  const database = overrides.database ?? env.DB_NAME;
  const { primary, replicas } = replicationNodes(overrides.primaryOnly ? { ...env, DB_READ_REPLICAS: [] } : env, database);
  const replicated = replicas.length > 0;
  const common = {
    host: env.DB_HOST,
    port: env.DB_PORT,
    username: env.DB_USERNAME,
    password: env.DB_PASSWORD,
    database,
    entities: ENTITIES,
    migrations: [migrationsGlob(env.DB_TYPE)],
    migrationsTableName: 'schema_migrations',
    migrationsTransactionMode: 'each' as const,
    synchronize: false,
    logging: (env.DB_LOGGING ? ['query', 'error', 'warn'] : ['error']) as LoggerOptions,
    maxQueryExecutionTime: 2000,
  };

  switch (env.DB_TYPE) {
    case 'postgres': {
      const ssl = env.DB_SSL ? { rejectUnauthorized: env.DB_SSL_REJECT_UNAUTHORIZED } : false;
      return {
        ...common,
        type: 'postgres',
        ssl,
        ...(replicated && {
          replication: {
            master: { ...primary, ssl },
            slaves: replicas.map((replica) => ({ ...replica, ssl })),
            defaultMode: 'master' as const,
          },
        }),
        poolSize: env.DB_POOL_SIZE,
        applicationName: 'api-boilerplate',
        extra: {
          statement_timeout: 30_000,
          idle_in_transaction_session_timeout: 60_000,
          connectionTimeoutMillis: 10_000,
          idleTimeoutMillis: 30_000,
          keepAlive: true,
        },
      };
    }
    case 'mysql':
      return {
        ...common,
        type: 'mysql',
        charset: 'utf8mb4_unicode_ci',
        timezone: 'Z',
        ssl: env.DB_SSL ? { rejectUnauthorized: env.DB_SSL_REJECT_UNAUTHORIZED } : undefined,
        poolSize: env.DB_POOL_SIZE,
        ...(replicated && {
          replication: {
            master: primary,
            slaves: replicas.map((replica) => ({ ...replica, poolSize: env.DB_REPLICA_POOL_SIZE ?? env.DB_POOL_SIZE })),
            defaultMode: 'master' as const,
          },
        }),
        supportBigNumbers: true,
        bigNumberStrings: false,
        connectTimeout: 10_000,
        extra: { enableKeepAlive: true, keepAliveInitialDelay: 10_000, maxIdle: env.DB_POOL_SIZE, idleTimeout: 30_000 },
      };
    case 'mssql':
      return {
        ...common,
        type: 'mssql',
        ...(replicated && {
          replication: { master: primary, slaves: replicas, defaultMode: 'master' as const },
        }),
        options: {
          encrypt: env.DB_SSL,
          trustServerCertificate: !env.DB_SSL_REJECT_UNAUTHORIZED,
          useUTC: true,
          appName: 'api-boilerplate',
        },
        pool: { max: env.DB_POOL_SIZE, min: 0, idleTimeoutMillis: 30_000, acquireTimeoutMillis: 10_000 },
        connectionTimeout: 10_000,
        requestTimeout: 30_000,
      };
  }
}
