import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import type { DataSource } from 'typeorm';
import { openDataSource } from './db.js';

const SCRATCH = 'app_it_mig';
const TABLES = [
  'users',
  'roles',
  'permissions',
  'role_permissions',
  'user_roles',
  'policies',
  'audit_trail',
  'audit_logs',
  'refresh_tokens',
  'refresh_token_revocations',
  'mfa_totp',
  'mfa_recovery_codes',
  'mfa_failures',
];

async function existingTables(dataSource: DataSource): Promise<string[]> {
  const runner = dataSource.createQueryRunner();
  try {
    const present: string[] = [];
    for (const table of TABLES) if (await runner.hasTable(table)) present.push(table);
    return present;
  } finally {
    await runner.release();
  }
}

async function appliedCount(dataSource: DataSource): Promise<number> {
  const runner = dataSource.createQueryRunner();
  try {
    if (!(await runner.hasTable('schema_migrations'))) return 0;
    const rows: { n: number | string }[] = await dataSource.query(
      `SELECT COUNT(*) AS ${dataSource.driver.escape('n')} FROM ${dataSource.driver.escape('schema_migrations')}`,
    );
    return Number(rows[0]!.n);
  } finally {
    await runner.release();
  }
}

describe(`migrations on ${process.env.DB_TYPE}`, () => {
  let dataSource: DataSource;

  beforeAll(async () => {
    const create = spawnSync(process.execPath, ['dist/database/cli.js', 'db:create'], {
      cwd: resolve(import.meta.dirname, '..', '..'),
      env: { ...process.env, DB_NAME: SCRATCH },
      encoding: 'utf8',
    });
    if (create.status !== 0) throw new Error(`db:create failed: ${create.stdout}${create.stderr}`);
    dataSource = await openDataSource(SCRATCH);
    await dataSource.dropDatabase();
  });

  afterAll(async () => {
    if (!dataSource) return;
    await dataSource.dropDatabase();
    await dataSource.destroy();
  });

  it('applies every migration on an empty database', async () => {
    const applied = await dataSource.runMigrations({ transaction: 'each' });
    expect(applied.length).toBe(dataSource.migrations.length);
    expect(applied.length).toBeGreaterThan(0);
    expect(await existingTables(dataSource)).toEqual(TABLES);
  });

  it('leaves no drift between the entities and the migrated schema', async () => {
    const sql = await dataSource.driver.createSchemaBuilder().log();
    expect(sql.upQueries.map((q) => q.query)).toEqual([]);
  });

  it('reverts every migration down to an empty schema', async () => {
    const total = await appliedCount(dataSource);
    for (let i = 0; i < total; i++) await dataSource.undoLastMigration({ transaction: 'each' });
    expect(await appliedCount(dataSource)).toBe(0);
    expect(await existingTables(dataSource)).toEqual([]);
  });

  it('applies again after a full revert, with no drift', async () => {
    const applied = await dataSource.runMigrations({ transaction: 'each' });
    expect(applied.length).toBe(dataSource.migrations.length);
    expect(await dataSource.showMigrations()).toBe(false);
    const sql = await dataSource.driver.createSchemaBuilder().log();
    expect(sql.upQueries.map((q) => q.query)).toEqual([]);
  });
});
