#!/usr/bin/env node
// Generates a migration per database from the difference between the entities and the
// schema of a migrated database. Usage:
//   npm run migration:generate -- <Name> [--db postgres|mysql|mssql]
// Each database is read through test/env/<db>.env; start it with docker compose first.
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = resolve(import.meta.dirname, '..');
const DATABASES = ['postgres', 'mysql', 'mssql'];

function parseArgs(argv) {
  const name = argv.find((a) => !a.startsWith('--'));
  const dbIndex = argv.indexOf('--db');
  const only = dbIndex >= 0 ? argv[dbIndex + 1] : undefined;
  if (!name || !/^[A-Z][A-Za-z0-9]*$/.test(name)) {
    throw new Error('Usage: npm run migration:generate -- <PascalCaseName> [--db postgres|mysql|mssql]');
  }
  if (only && !DATABASES.includes(only)) throw new Error(`Unknown database ${only}`);
  return { name, databases: only ? [only] : DATABASES, child: argv.includes('--child') };
}

function literal(sql) {
  return '`' + sql.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${') + '`';
}

function statement(query) {
  const params = query.parameters?.length ? `, ${JSON.stringify(query.parameters)}` : '';
  return `    await queryRunner.query(${literal(query.query)}${params});`;
}

async function generateFor(dbType, name, timestamp) {
  process.env.ENV_FILE = join(ROOT, 'test', 'env', `${dbType}.env`);
  process.loadEnvFile(process.env.ENV_FILE);
  process.env.TZ = 'UTC';
  const dist = (path) => pathToFileURL(join(ROOT, 'dist', path)).href;
  const { loadEnv } = await import(dist('config/env.js'));
  const { typeOrmOptions } = await import(dist('database/typeorm-options.js'));
  const { DataSource } = await import('typeorm');

  const env = loadEnv();
  const dataSource = new DataSource(typeOrmOptions(env, { primaryOnly: true }));
  await dataSource.initialize();
  try {
    await dataSource.runMigrations({ transaction: 'each' });
    const sql = await dataSource.driver.createSchemaBuilder().log();
    if (sql.upQueries.length === 0) {
      console.log(`[${dbType}] schema is up to date, nothing generated`);
      return;
    }
    const className = `${name}${timestamp}`;
    const body = [
      "import type { MigrationInterface, QueryRunner } from 'typeorm';",
      '',
      `export class ${className} implements MigrationInterface {`,
      `  name = '${className}';`,
      '',
      '  async up(queryRunner: QueryRunner): Promise<void> {',
      ...sql.upQueries.map(statement),
      '  }',
      '',
      '  async down(queryRunner: QueryRunner): Promise<void> {',
      ...[...sql.downQueries].reverse().map(statement),
      '  }',
      '}',
      '',
    ].join('\n');
    const directory = join(ROOT, 'src', 'database', 'migrations', dbType);
    mkdirSync(directory, { recursive: true });
    const file = join(directory, `${timestamp}-${name}.ts`);
    writeFileSync(file, body);
    console.log(`[${dbType}] wrote ${file} (${sql.upQueries.length} statements)`);
  } finally {
    await dataSource.destroy();
  }
}

const args = parseArgs(process.argv.slice(2));
if (args.child) {
  const dbType = process.argv[process.argv.indexOf('--db') + 1];
  const timestamp = process.argv[process.argv.indexOf('--timestamp') + 1];
  await generateFor(dbType, args.name, timestamp);
} else {
  const build = spawnSync('npx nest build', { cwd: ROOT, stdio: 'inherit', shell: true });
  if (build.status !== 0) process.exit(build.status ?? 1);
  const timestamp = String(Date.now());
  for (const dbType of args.databases) {
    const create = spawnSync(process.execPath, ['dist/database/cli.js', 'db:create'], {
      cwd: ROOT,
      stdio: 'inherit',
      env: { ...process.env, ENV_FILE: join(ROOT, 'test', 'env', `${dbType}.env`) },
    });
    if (create.status !== 0) process.exit(create.status ?? 1);
    // A child per database: the column types are chosen from DB_TYPE when the entities load.
    const child = spawnSync(
      process.execPath,
      [import.meta.filename, args.name, '--child', '--db', dbType, '--timestamp', timestamp],
      { cwd: ROOT, stdio: 'inherit', env: { ...process.env, DB_TYPE: dbType } },
    );
    if (child.status !== 0) process.exit(child.status ?? 1);
  }
}
