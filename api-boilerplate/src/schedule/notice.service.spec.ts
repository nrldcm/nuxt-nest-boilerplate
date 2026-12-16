import { QueryFailedError, type DataSource } from 'typeorm';
import type { AuditService } from '../audit/audit.service.js';
import type { InAppNotificationsService } from '../notifications/in-app-notifications.service.js';
import { ActivityNoticeEntity } from './entities/activity-notice.entity.js';
import type { ScheduledActivityEntity } from './entities/scheduled-activity.entity.js';
import { NoticeService } from './notice.service.js';

const activity = {
  id: 'act-1',
  type: 'update',
  title: 'Spring update',
  startsAt: new Date('2026-12-15T14:00:00Z'),
  endsAt: new Date('2026-12-15T14:15:00Z'),
  timezone: 'Asia/Manila',
  impact: 'unavailable',
  affected: [],
  message: null,
  audience: ['manager'],
  channels: ['email'],
} as unknown as ScheduledActivityEntity;

function setup() {
  const rows: ActivityNoticeEntity[] = [];
  const repository = {
    insert: vi.fn(async (row: ActivityNoticeEntity) => {
      if (rows.some((r) => r.activityId === row.activityId && r.noticeKey === row.noticeKey)) throw new QueryFailedError('INSERT', [], Object.assign(new Error('duplicate key'), { code: '23505' }));
      rows.push({ ...row });
    }),
    update: vi.fn(async (criteria: { id: string }, patch: Partial<ActivityNoticeEntity>) => void Object.assign(rows.find((r) => r.id === criteria.id)!, patch)),
    find: vi.fn(async () => rows.filter((r) => r.state === 'sending')),
    existsBy: vi.fn(async (where: { activityId: string; noticeKey: string }) => rows.some((r) => r.activityId === where.activityId && r.noticeKey === where.noticeKey)),
  };
  const audit = { record: vi.fn(async () => undefined) };
  const inApp = { broadcast: vi.fn(async () => ({ inApp: 1, email: 0, sms: 0 })) };
  const service = new NoticeService({ getRepository: () => repository } as unknown as DataSource, audit as unknown as AuditService, inApp as unknown as InAppNotificationsService);
  return { service, rows, audit, inApp, repository };
}

describe('NoticeService', () => {
  it('sends a notice to the audience, in the channels asked for, and records that it was delivered', async () => {
    const { service, rows, inApp, audit } = setup();
    expect(await service.publish(activity, 'scheduled', 'scheduled')).toBe(true);
    expect(inApp.broadcast).toHaveBeenCalledWith(
      expect.objectContaining({ type: `activity:${rows[0]!.id}`, audience: ['manager'], category: 'system', severity: 'warning', extraChannels: ['email'], resume: false, title: expect.stringMatching(/^Planned update on /) }),
    );
    expect(rows[0]).toMatchObject({ state: 'delivered', noticeKey: 'scheduled', kind: 'scheduled' });
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'system:activity-notice', resourceId: 'act-1' }));
  });

  it('never sends the same notice twice, however many times it is asked', async () => {
    const { service, inApp, rows } = setup();
    const results = await Promise.all([service.publish(activity, 'cancelled', 'cancelled'), service.publish(activity, 'cancelled', 'cancelled'), service.publish(activity, 'cancelled', 'cancelled')]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(inApp.broadcast).toHaveBeenCalledTimes(1);
    expect(rows).toHaveLength(1);
  });

  it('keeps each moved time and each reminder separate', async () => {
    const { service, inApp } = setup();
    await service.publish(activity, 'moved', 'moved:2');
    await service.publish(activity, 'moved', 'moved:3');
    await service.publish(activity, 'reminder', 'r1:60', { minutes: 60 });
    await service.publish(activity, 'reminder', 'r2:60', { minutes: 60 });
    expect(inApp.broadcast).toHaveBeenCalledTimes(4);
  });

  it('marks a skipped notice as done without sending it', async () => {
    const { service, inApp, rows } = setup();
    await service.skip(activity, 'reminder', 'r1:1440');
    expect(rows[0]).toMatchObject({ state: 'skipped', noticeKey: 'r1:1440' });
    expect(inApp.broadcast).not.toHaveBeenCalled();
    expect(await service.publish(activity, 'reminder', 'r1:1440', { minutes: 1440 })).toBe(false);
  });

  it('leaves a notice open for a later retry when the delivery fails part-way, and finishes it without repeating', async () => {
    const { service, inApp, rows } = setup();
    inApp.broadcast.mockRejectedValueOnce(new Error('database restarted'));
    expect(await service.publish(activity, 'start', 'start')).toBe(true);
    expect(rows[0]!.state).toBe('sending');
    rows[0]!.createdAt = new Date(Date.now() - 10 * 60_000);
    expect(await service.resumeStuck()).toBe(1);
    expect(inApp.broadcast).toHaveBeenLastCalledWith(expect.objectContaining({ resume: true }));
    expect(rows[0]!.state).toBe('delivered');
    expect(await service.resumeStuck()).toBe(0);
  });

  it('tells the developers, and only them, about a failure', async () => {
    const { service, inApp } = setup();
    expect(await service.publishFailure(activity, 'Restart is turned off.')).toBe(true);
    expect(inApp.broadcast).toHaveBeenCalledWith(expect.objectContaining({ audience: ['developer'], extraChannels: [], title: 'A scheduled activity did not run', body: '"Spring update" did not run: Restart is turned off.' }));
    expect(await service.publishFailure(activity, 'Again')).toBe(false);
  });

  it('knows whether an activity was announced', async () => {
    const { service } = setup();
    expect(await service.wasAnnounced('act-1')).toBe(false);
    await service.publish(activity, 'scheduled', 'scheduled');
    expect(await service.wasAnnounced('act-1')).toBe(true);
  });
});
