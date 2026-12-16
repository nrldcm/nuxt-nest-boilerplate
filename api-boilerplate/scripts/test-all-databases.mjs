#!/usr/bin/env node
// Builds once, then runs the e2e and integration suites against every database.
// Start the databases first: docker compose --profile mysql --profile mssql up -d
// --replicas runs every suite with the primary as its own read replica (DB_READ_REPLICAS), to prove the routing.
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const replicas = args.includes('--replicas');
const only = args.filter((arg) => !arg.startsWith('--'));
const databases = only.length > 0 ? only : ['postgres', 'mysql', 'mssql'];

const build = spawnSync('npx nest build', { cwd: ROOT, stdio: 'inherit', shell: true });
if (build.status !== 0) process.exit(build.status ?? 1);

const results = [];
for (const db of databases) {
  console.log(`\n=== ${db} ===`);
  const started = Date.now();
  const run = spawnSync('npx vitest run --config ./vitest.config.e2e.ts', {
    cwd: ROOT,
    stdio: 'inherit',
    shell: true,
    env: { ...process.env, E2E_DB: db, ...(replicas && { E2E_READ_REPLICAS: 'self' }) },
  });
  results.push({ db, ok: run.status === 0, seconds: Math.round((Date.now() - started) / 1000) });
}

console.log('\nSummary');
for (const { db, ok, seconds } of results) console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${db.padEnd(8)} ${seconds}s`);
process.exit(results.every((r) => r.ok) ? 0 : 1);
