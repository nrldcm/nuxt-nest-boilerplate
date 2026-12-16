import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadTestEnv } from './env.js';

const ROOT = resolve(import.meta.dirname, '..');
const DIST = process.env.E2E_DIST ?? 'dist';

function cli(command: string): void {
  const result = spawnSync(process.execPath, [`${DIST}/database/cli.js`, command], {
    cwd: ROOT,
    env: process.env,
    encoding: 'utf8',
  });
  if (result.status !== 0) throw new Error(`${command} failed:\n${result.stdout}\n${result.stderr}`);
}

/** Existing specs call sensitive endpoints without a second factor; the MFA specs switch the policy on for themselves. */
async function relaxStepUpPolicy(): Promise<void> {
  const { DataSource } = await import('typeorm');
  const { loadEnv } = await import(pathToFileURL(resolve(ROOT, `${DIST}/config/env.js`)).href);
  const { typeOrmOptions } = await import(pathToFileURL(resolve(ROOT, `${DIST}/database/typeorm-options.js`)).href);
  const dataSource = new DataSource(typeOrmOptions(loadEnv(), { primaryOnly: true }));
  await dataSource.initialize();
  try {
    const { AppSettingEntity } = await import(pathToFileURL(resolve(ROOT, `${DIST}/settings/entities/app-setting.entity.js`)).href);
    const allowedMethods = ['sms', 'email', 'totp', 'backup', 'approve', 'passkey', 'inapp'];
    const context = { required: false, allowedMethods };
    await dataSource.getRepository(AppSettingEntity).save({
      key: 'security.mfa',
      value: { contexts: { login: context, sensitive: context }, rememberDeviceDays: 30 },
      updatedById: null,
    });
  } finally {
    await dataSource.destroy();
  }
}

/** Recreates the schema from the migrations and seeds it, once per run. */
export default async function setup(): Promise<void> {
  const db = loadTestEnv();
  cli('db:create');
  const { DataSource } = await import('typeorm');
  const { loadEnv } = await import(pathToFileURL(resolve(ROOT, `${DIST}/config/env.js`)).href);
  const { typeOrmOptions } = await import(pathToFileURL(resolve(ROOT, `${DIST}/database/typeorm-options.js`)).href);
  const dataSource = new DataSource(typeOrmOptions(loadEnv(), { primaryOnly: true }));
  await dataSource.initialize();
  try {
    await dataSource.dropDatabase();
  } finally {
    await dataSource.destroy();
  }
  cli('migrate');
  cli('seed');
  await relaxStepUpPolicy();
  console.log(`[e2e] ${db}: schema migrated and seeded`);
}
