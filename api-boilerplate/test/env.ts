import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

export const DATABASES = ['postgres', 'mysql', 'mssql'] as const;
export type TestDatabase = (typeof DATABASES)[number];

export function testDatabase(): TestDatabase {
  const value = (process.env.E2E_DB ?? 'postgres') as TestDatabase;
  if (!DATABASES.includes(value)) throw new Error(`E2E_DB must be one of ${DATABASES.join(', ')}`);
  return value;
}

/**
 * Loads test/env/<db>.env into process.env, overriding anything already set. E2E_READ_REPLICAS=self runs
 * the suites with the primary as its own read replica; any other value is used as DB_READ_REPLICAS.
 */
export function loadTestEnv(): TestDatabase {
  const db = testDatabase();
  const file = resolve(import.meta.dirname, 'env', `${db}.env`);
  if (!existsSync(file)) throw new Error(`Missing ${file}`);
  for (const key of Object.keys(process.env)) if (key.startsWith('DB_')) delete process.env[key];
  const name = process.env.E2E_DB_NAME;
  process.loadEnvFile(file);
  if (name) process.env.DB_NAME = name;
  const replicas = process.env.E2E_READ_REPLICAS;
  if (replicas) process.env.DB_READ_REPLICAS = replicas === 'self' ? `${process.env.DB_HOST}:${process.env.DB_PORT}` : replicas;
  process.env.TZ = 'UTC';
  process.env.ENV_FILE = file;
  if (!existsSync(resolve(import.meta.dirname, '..', process.env.E2E_DIST ?? 'dist', 'app.module.js'))) {
    throw new Error('dist/ is missing: run `npm run build` before the e2e tests');
  }
  return db;
}
