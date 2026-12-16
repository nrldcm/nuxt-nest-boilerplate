import type { DataSource } from 'typeorm';
import type { ScheduledActivityEntity } from './entities/scheduled-activity.entity.js';
import type { ScheduleSchema } from './schedule-schema.js';
import { UpcomingService } from './upcoming.service.js';

const NOW = new Date('2026-12-15T10:00:00Z');
const hours = (n: number) => new Date(NOW.getTime() + n * 3600_000);

function row(patch: Partial<ScheduledActivityEntity>): ScheduledActivityEntity {
  return {
    id: 'a1',
    type: 'restart',
    title: 'Internal restart job',
    startsAt: hours(2),
    endsAt: hours(2.25),
    timezone: 'Asia/Manila',
    payload: { service: 'api', mode: 'rolling' },
    audience: 'all',
    impact: 'unavailable',
    affected: [],
    message: null,
    channels: [],
    reminders: [],
    status: 'scheduled',
    createdById: 'secret-author',
    requiresApproval: false,
    approvedById: null,
    ...patch,
  } as ScheduledActivityEntity;
}

function setup(rows: ScheduledActivityEntity[], ready = true) {
  const find = vi.fn(async () => rows);
  const service = new UpcomingService({ getRepository: () => ({ find }) } as unknown as DataSource, { ready: async () => ready } as unknown as ScheduleSchema);
  return { service, find };
}

describe('UpcomingService', () => {
  it('lists an announced activity in plain words and leaks nothing internal', async () => {
    const { service } = setup([row({})]);
    const [item] = await service.forRoles(null, NOW);
    expect(item).toEqual({
      id: 'a1',
      kind: 'update',
      title: 'Planned update',
      message: 'The app may be unavailable for about 15 minutes. Please save your work before then. You may be signed out briefly.',
      startsAt: hours(2).toISOString(),
      endsAt: hours(2.25).toISOString(),
      timezone: 'Asia/Manila',
      impact: 'unavailable',
      status: 'scheduled',
    });
    expect(JSON.stringify(item)).not.toMatch(/restart|payload|secret-author|Internal|rolling/i);
  });

  it('only shows what is within 72 hours, plus whatever is in progress', async () => {
    const { service } = setup([row({ id: 'near' }), row({ id: 'far', startsAt: hours(73) }), row({ id: 'running', status: 'in_progress', startsAt: hours(-1), endsAt: hours(1) })]);
    expect((await service.forRoles(null, NOW)).map((i) => i.id)).toEqual(['near', 'running']);
  });

  it('shows a role-only activity to that role, not to a visitor or other roles', async () => {
    const { service } = setup([row({ audience: ['manager'] })]);
    expect(await service.forRoles(null, NOW)).toEqual([]);
    expect(await service.forRoles(['user'], NOW)).toEqual([]);
    expect(await service.forRoles(['user', 'manager'], NOW)).toHaveLength(1);
  });

  it('holds back an activity that still waits for approval', async () => {
    const { service } = setup([row({ id: 'waiting', requiresApproval: true }), row({ id: 'approved', requiresApproval: true, approvedById: 'someone' })]);
    expect((await service.forRoles(null, NOW)).map((i) => i.id)).toEqual(['approved']);
  });

  it('uses plain kinds and the progress wording during an activity', async () => {
    const { service } = setup([row({ id: 'm', type: 'maintenance', status: 'in_progress', startsAt: hours(-1) }), row({ id: 'f', type: 'feature_downtime', affected: ['Facebook sign-in'], impact: 'partial' }), row({ id: 'c', type: 'custom', title: 'Open day', impact: 'none' })]);
    const items = await service.forRoles(null, NOW);
    expect(items.map((i) => [i.id, i.kind, i.title])).toEqual([
      ['m', 'maintenance', 'Maintenance in progress'],
      ['f', 'feature', 'Facebook sign-in will be unavailable'],
      ['c', 'notice', 'Open day'],
    ]);
  });

  it('is empty, without touching the database, until the tables exist', async () => {
    const { service, find } = setup([row({})], false);
    expect(await service.forRoles(null, NOW)).toEqual([]);
    expect(find).not.toHaveBeenCalled();
  });

  it('caches for 10 seconds and forgets on invalidate', async () => {
    const { service, find } = setup([row({})]);
    await service.forRoles(null, NOW);
    await service.forRoles(['user'], new Date(NOW.getTime() + 5_000));
    expect(find).toHaveBeenCalledTimes(1);
    await service.forRoles(null, new Date(NOW.getTime() + 11_000));
    expect(find).toHaveBeenCalledTimes(2);
    service.invalidate();
    await service.forRoles(null, new Date(NOW.getTime() + 12_000));
    expect(find).toHaveBeenCalledTimes(3);
  });
});
