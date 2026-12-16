import '../bootstrap-env.js';
import { DataSource } from 'typeorm';
import { loadEnv, type Env } from '../config/env.js';
import { seed } from './seed.js';
import { typeOrmOptions } from './typeorm-options.js';

async function createDatabase(env: Env): Promise<void> {
  const admin = new DataSource({
    ...typeOrmOptions(env, {
      primaryOnly: true,
      database: env.DB_TYPE === 'postgres' ? 'postgres' : env.DB_TYPE === 'mssql' ? 'master' : '',
    }),
    entities: [],
    migrations: [],
  } as never);
  await admin.initialize();
  try {
    const name = env.DB_NAME;
    if (env.DB_TYPE === 'postgres') {
      const rows: unknown[] = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
      if (rows.length === 0) await admin.query(`CREATE DATABASE "${name}"`);
    } else if (env.DB_TYPE === 'mysql') {
      await admin.query(`CREATE DATABASE IF NOT EXISTS \`${name}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
    } else {
      await admin.query(`IF DB_ID(@0) IS NULL EXEC('CREATE DATABASE [${name}]')`, [name]);
    }
    console.log(`Database ${name} is ready`);
  } finally {
    await admin.destroy();
  }
}

async function withDataSource(env: Env, fn: (ds: DataSource) => Promise<void>): Promise<void> {
  const dataSource = new DataSource(typeOrmOptions(env, { primaryOnly: true }));
  await dataSource.initialize();
  try {
    await fn(dataSource);
  } finally {
    await dataSource.destroy();
  }
}

async function main(): Promise<void> {
  const env = loadEnv();
  const command = process.argv[2];
  switch (command) {
    case 'db:create':
      return createDatabase(env);
    case 'migrate':
      return withDataSource(env, async (ds) => {
        const applied = await ds.runMigrations({ transaction: 'each' });
        console.log(applied.length ? `Applied: ${applied.map((m) => m.name).join(', ')}` : 'No pending migrations');
      });
    case 'migrate:revert':
      return withDataSource(env, async (ds) => {
        await ds.undoLastMigration({ transaction: 'each' });
        console.log('Reverted the last migration');
      });
    case 'seed':
      return withDataSource(env, (ds) =>
        seed(ds, {
          admin:
            env.SEED_ADMIN_EMAIL && env.SEED_ADMIN_PASSWORD
              ? { email: env.SEED_ADMIN_EMAIL, password: env.SEED_ADMIN_PASSWORD }
              : undefined,
          developer:
            env.SEED_DEV_EMAIL && env.SEED_DEV_PASSWORD
              ? { email: env.SEED_DEV_EMAIL, password: env.SEED_DEV_PASSWORD }
              : undefined,
          log: (message) => console.log(message),
        }),
      );
    default:
      throw new Error('Usage: node dist/database/cli.js <db:create|migrate|migrate:revert|seed>');
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
