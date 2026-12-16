import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { LessThan, type DataSource } from 'typeorm';
import { AuditService } from '../audit/audit.service.js';
import { newId } from '../database/columns.js';
import { isUniqueViolation } from '../database/errors.js';
import type { BroadcastDraft } from '../notifications/broadcast.js';
import { InAppNotificationsService } from '../notifications/in-app-notifications.service.js';
import { renderNotice, type NoticeKind, type RenderedNotice } from './activity-messages.js';
import { ActivityNoticeEntity } from './entities/activity-notice.entity.js';
import type { ScheduledActivityEntity } from './entities/scheduled-activity.entity.js';
import { noticeKey } from './schedule-plan.js';

const STUCK_AFTER_MS = 2 * 60_000;
/** Only the developer role can schedule activities, so only developers can act on a failed one. */
export const FAILURE_AUDIENCE = ['developer'] as const;

export const contextOf = (activity: ScheduledActivityEntity) => ({
  type: activity.type,
  title: activity.title,
  startsAt: activity.startsAt,
  endsAt: activity.endsAt,
  timezone: activity.timezone,
  impact: activity.impact,
  affected: activity.affected,
  message: activity.message,
});

/**
 * Sends each notice of an activity at most once. A row in `activity_notices` is the claim: whoever inserts
 * it sends the notice, and a notice whose delivery was cut short is finished later without repeating it.
 */
@Injectable()
export class NoticeService {
  private readonly logger = new Logger(NoticeService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly audit: AuditService,
    private readonly inApp: InAppNotificationsService,
  ) {}

  async claimedKeys(activityIds: readonly string[]): Promise<Map<string, Set<string>>> {
    const claimed = new Map<string, Set<string>>();
    if (activityIds.length === 0) return claimed;
    const rows = await this.dataSource.getRepository(ActivityNoticeEntity).createQueryBuilder('n').select(['n.activityId', 'n.noticeKey']).where('n.activity_id IN (:...ids)', { ids: activityIds }).getMany();
    for (const row of rows) claimed.set(row.activityId, (claimed.get(row.activityId) ?? new Set()).add(row.noticeKey));
    return claimed;
  }

  async wasAnnounced(activityId: string): Promise<boolean> {
    return this.dataSource.getRepository(ActivityNoticeEntity).existsBy({ activityId, noticeKey: noticeKey.scheduled() });
  }

  /** Returns false when the notice was already sent (or claimed) before. */
  async publish(activity: ScheduledActivityEntity, kind: NoticeKind, key: string, options: { minutes?: number } = {}): Promise<boolean> {
    return this.deliver(activity, key, kind, renderNotice(kind, contextOf(activity), options), activity.audience, activity.channels);
  }

  /** Marks a notice as not needed, so a later tick does not send it. */
  async skip(activity: ScheduledActivityEntity, kind: NoticeKind, key: string): Promise<void> {
    await this.claim(activity.id, key, kind, { title: '', body: '', severity: 'info' }, activity.audience, [], 'skipped');
  }

  /** Tells the developers that something they scheduled did not run. */
  async publishFailure(activity: ScheduledActivityEntity, reason: string): Promise<boolean> {
    const notice: RenderedNotice = { severity: 'warning', title: 'A scheduled activity did not run', body: `"${activity.title}" did not run: ${reason}` };
    return this.deliver(activity, noticeKey.failed(), 'failed', notice, [...FAILURE_AUDIENCE], []);
  }

  /** Finishes notices whose delivery stopped part-way, for example when the instance restarted during it. */
  async resumeStuck(now = new Date()): Promise<number> {
    const rows = await this.dataSource.getRepository(ActivityNoticeEntity).find({ where: { state: 'sending', createdAt: LessThan(new Date(now.getTime() - STUCK_AFTER_MS)) }, take: 20 });
    for (const row of rows) {
      await this.send(row, true).catch((error: unknown) => this.logger.error(`Could not finish notice ${row.id}`, error instanceof Error ? error.stack : error));
    }
    return rows.length;
  }

  private async deliver(activity: ScheduledActivityEntity, key: string, kind: string, notice: RenderedNotice, audience: ActivityNoticeEntity['audience'], channels: ActivityNoticeEntity['channels']): Promise<boolean> {
    const row = await this.claim(activity.id, key, kind, notice, audience, channels, 'sending');
    if (!row) return false;
    await this.audit.record({ action: 'system:activity-notice', outcome: 'success', resourceType: 'system', resourceId: activity.id, details: { kind, noticeKey: key, title: notice.title } });
    await this.send(row, false);
    return true;
  }

  private async claim(activityId: string, key: string, kind: string, notice: RenderedNotice, audience: ActivityNoticeEntity['audience'], channels: ActivityNoticeEntity['channels'], state: 'sending' | 'skipped'): Promise<ActivityNoticeEntity | null> {
    const row: Omit<ActivityNoticeEntity, 'createdAt'> & { createdAt?: Date } = {
      id: newId(),
      activityId,
      noticeKey: key,
      kind,
      severity: notice.severity,
      title: notice.title.slice(0, 200),
      body: notice.body.slice(0, 1000),
      audience,
      channels,
      state,
      createdAt: new Date(),
      deliveredAt: state === 'skipped' ? new Date() : null,
    };
    try {
      await this.dataSource.getRepository(ActivityNoticeEntity).insert(row);
    } catch (error) {
      if (isUniqueViolation(error)) return null;
      throw error;
    }
    return state === 'sending' ? (row as ActivityNoticeEntity) : null;
  }

  private async send(row: ActivityNoticeEntity, resume: boolean): Promise<void> {
    const draft: BroadcastDraft = {
      type: `activity:${row.id}`,
      audience: row.audience,
      category: 'system',
      severity: row.severity,
      title: row.title,
      body: row.body,
      extraChannels: row.channels,
      changes: { activityId: row.activityId, kind: row.kind },
      actions: ['open-notice'],
      resume,
    };
    try {
      await this.inApp.broadcast(draft);
      await this.dataSource.getRepository(ActivityNoticeEntity).update({ id: row.id }, { state: 'delivered', deliveredAt: new Date() });
    } catch (error) {
      this.logger.error(`Delivery of notice ${row.id} stopped; it will be finished later`, error instanceof Error ? error.stack : error);
    }
  }
}
