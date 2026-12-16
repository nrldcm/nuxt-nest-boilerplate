import type { DataSource } from 'typeorm';
import { ScheduleSchema } from './schedule-schema.js';

function setup(tables: () => string[] | Error) {
  const hasTable = vi.fn(async (name: string) => {
    const present = tables();
    if (present instanceof Error) throw present;
    return present.includes(name);
  });
  const release = vi.fn(async () => undefined);
  const dataSource = { createQueryRunner: () => ({ hasTable, release }) };
  return { schema: new ScheduleSchema(dataSource as unknown as DataSource), hasTable, release };
}

const ALL = ['scheduled_activities', 'scheduler_leases', 'activity_notices'];

describe('ScheduleSchema', () => {
  it('is ready once every table exists, and stops asking', async () => {
    const { schema, hasTable } = setup(() => ALL);
    expect(await schema.ready(1_000)).toBe(true);
    expect(await schema.ready(2_000)).toBe(true);
    expect(hasTable).toHaveBeenCalledTimes(3);
  });

  it('stays quiet while a table is missing, and looks again only every 30 seconds', async () => {
    let present = ALL.slice(0, 2);
    const { schema, hasTable, release } = setup(() => present);
    expect(await schema.ready(1_000)).toBe(false);
    const calls = hasTable.mock.calls.length;
    expect(await schema.ready(10_000)).toBe(false);
    expect(hasTable).toHaveBeenCalledTimes(calls);
    present = ALL;
    expect(await schema.ready(40_000)).toBe(true);
    expect(release).toHaveBeenCalledTimes(2);
  });

  it('treats a failing check as not ready instead of throwing', async () => {
    const { schema } = setup(() => new Error('connection lost'));
    await expect(schema.ready(1_000)).resolves.toBe(false);
  });
});
