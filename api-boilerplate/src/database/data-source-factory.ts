import { Logger } from '@nestjs/common';
import { DataSource, type DataSourceOptions } from 'typeorm';

const logger = new Logger('Database');

interface ReplicatedOptions {
  replication?: { master: unknown; slaves: unknown[]; defaultMode?: string };
}

function withoutReplicas(options: DataSourceOptions): DataSourceOptions {
  const { replication: _replication, ...rest } = options as DataSourceOptions & ReplicatedOptions;
  return rest as DataSourceOptions;
}

/** TypeORM sizes every pool from `poolSize`; PostgreSQL replica pools are resized after they open. */
function resizeReplicaPools(dataSource: DataSource, size: number | undefined): void {
  if (size === undefined || dataSource.options.type !== 'postgres') return;
  const slaves = (dataSource.driver as unknown as { slaves?: { options?: { max?: number } }[] }).slaves ?? [];
  for (const pool of slaves) if (pool.options) pool.options.max = size;
}

/**
 * Opens the data source. When a configured replica is unreachable at startup the
 * application still boots, on the primary alone, instead of failing readiness for a
 * node that only serves optional reads.
 */
export async function openDataSource(options: DataSourceOptions, replicaPoolSize?: number): Promise<DataSource> {
  const replicated = ((options as ReplicatedOptions).replication?.slaves.length ?? 0) > 0;
  const dataSource = new DataSource(options);
  try {
    await dataSource.initialize();
  } catch (error) {
    if (!replicated) throw error;
    logger.warn(`Read replicas unreachable at startup, running on the primary only: ${error instanceof Error ? error.message : String(error)}`);
    const primary = new DataSource(withoutReplicas(options));
    return primary.initialize();
  }
  resizeReplicaPools(dataSource, replicaPoolSize);
  return dataSource;
}
