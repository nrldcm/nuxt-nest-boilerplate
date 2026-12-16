import { Logger } from '@nestjs/common';
import type { DataSourceOptions } from 'typeorm';
import { openDataSource } from './data-source-factory.js';

const initialize = vi.hoisted(() => vi.fn());
const constructed = vi.hoisted(() => [] as { options: unknown; driver: unknown }[]);

vi.mock('typeorm', async (importOriginal) => {
  const actual = await importOriginal<typeof import('typeorm')>();
  class FakeDataSource {
    driver = { slaves: [{ options: { max: 10 } }, { options: { max: 10 } }] };
    constructor(public options: unknown) {
      constructed.push(this);
    }
    initialize() {
      return initialize(this.options).then(() => this);
    }
  }
  return { ...actual, DataSource: FakeDataSource };
});

const replicated = {
  type: 'postgres',
  replication: { master: { host: 'primary' }, slaves: [{ host: 'replica' }], defaultMode: 'master' },
} as unknown as DataSourceOptions;

describe('openDataSource', () => {
  let warn: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    constructed.length = 0;
    initialize.mockReset();
    warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  it('opens the data source with its replicas', async () => {
    initialize.mockResolvedValue(undefined);
    const dataSource = await openDataSource(replicated);
    expect(constructed).toHaveLength(1);
    expect((dataSource.options as unknown as { replication: unknown }).replication).toBeDefined();
  });

  it('resizes PostgreSQL replica pools when a size is given', async () => {
    initialize.mockResolvedValue(undefined);
    const dataSource = await openDataSource(replicated, 3);
    expect((dataSource.driver as unknown as { slaves: { options: { max: number } }[] }).slaves.map((s) => s.options.max)).toEqual([3, 3]);
  });

  it('boots on the primary alone when a replica is unreachable at startup', async () => {
    initialize.mockRejectedValueOnce(new Error('connect ECONNREFUSED')).mockResolvedValueOnce(undefined);
    const dataSource = await openDataSource(replicated);
    expect(constructed).toHaveLength(2);
    expect(dataSource.options).not.toHaveProperty('replication');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('running on the primary only'));
  });

  it('fails when the primary itself is unreachable', async () => {
    initialize.mockRejectedValue(new Error('connect ECONNREFUSED'));
    await expect(openDataSource(replicated)).rejects.toThrow('ECONNREFUSED');
  });

  it('does not retry without replicas', async () => {
    initialize.mockRejectedValue(new Error('down'));
    await expect(openDataSource({ type: 'postgres' } as DataSourceOptions)).rejects.toThrow('down');
    expect(constructed).toHaveLength(1);
  });
});
