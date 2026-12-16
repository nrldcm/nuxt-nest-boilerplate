import { DataSource, type ObjectLiteral, type Repository } from 'typeorm';
import { loadEnv } from '../../dist/config/env.js';
import { typeOrmOptions } from '../../dist/database/typeorm-options.js';

export async function openDataSource(database?: string): Promise<DataSource> {
  const env = loadEnv();
  const dataSource = new DataSource(typeOrmOptions(database ? { ...env, DB_NAME: database } : env));
  await dataSource.initialize();
  return dataSource;
}

/** Bulk insert in chunks that stay under SQL Server's 2100-parameter limit. */
export async function insertChunked<T extends ObjectLiteral>(repository: Repository<T>, rows: T[]): Promise<void> {
  const columns = repository.metadata.columns.length;
  const size = Math.max(1, Math.floor(2000 / columns));
  for (let i = 0; i < rows.length; i += size) {
    await repository.insert(rows.slice(i, i + size).map((row) => ({ ...row })) as never);
  }
}

export function sorted(ids: Iterable<string>): string[] {
  return [...ids].sort();
}

export async function timed<T>(fn: () => Promise<T>): Promise<{ result: T; ms: number }> {
  const start = performance.now();
  const result = await fn();
  return { result, ms: Math.round(performance.now() - start) };
}
