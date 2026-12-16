import { Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import { In, type DataSource } from 'typeorm';
import { AuditService } from '../audit/audit.service.js';
import type { Env } from '../config/env.js';
import { RuntimeConfigService } from '../system/runtime-config.service.js';
import { ActivityExecutor, ActivityFailure } from './activity-executor.js';
import { ScheduledActivityEntity, type ActivityResult } from './entities/scheduled-activity.entity.js';
import { LeaseService } from './lease.service.js';
import { NoticeService } from './notice.service.js';
import { noticeKey, planActivity, SETTLES, type PlanStep } from './schedule-plan.js';
import { ScheduleSchema } from './schedule-schema.js';
import { UpcomingService } from './upcoming.service.js';

const SETTLE_TIMEOUT_MS = 30 * 60_000;

/**
 * Looks for due work every few seconds, in every API instance. An activity is worked on only while its
 * lease is held, and a step is recorded with a conditional update, so each runs once even when two
 * instances see it at the same moment or one of them crashes half-way.
 */
@Injectable()
export class RunnerService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(RunnerService.name);
  private timer?: NodeJS.Timeout;
  private running = false;
  private failureLogged = false;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly leases: LeaseService,
    private readonly notices: NoticeService,
    private readonly executor: ActivityExecutor,
    private readonly runtime: RuntimeConfigService,
    private readonly schema: ScheduleSchema,
    private readonly audit: AuditService,
    private readonly upcoming: UpcomingService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.config.get('SCHEDULER_ENABLED', { infer: true })) return;
    this.timer = setInterval(() => void this.tick(), this.config.get('SCHEDULER_TICK_MS', { infer: true }));
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** One pass over everything that may be due. Safe to call at any time and from several instances at once. */
  async tick(now = new Date()): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      if (!(await this.schema.ready())) return;
      const open = await this.dataSource.getRepository(ScheduledActivityEntity).find({ where: { status: In(['scheduled', 'in_progress']) }, order: { startsAt: 'ASC' }, take: 200 });
      const claimed = await this.notices.claimedKeys(open.map((activity) => activity.id));
      const graceMs = this.runtime.missedGraceMinutes() * 60_000;
      for (const activity of open) {
        if (this.plan(activity, claimed.get(activity.id) ?? new Set(), now, graceMs).length > 0) await this.work(activity, now, graceMs);
      }
      await this.notices.resumeStuck(now);
      await this.leases.purge(now);
      this.failureLogged = false;
    } catch (error) {
      if (!this.failureLogged) this.logger.error('The schedule runner failed', error instanceof Error ? error.stack : error);
      this.failureLogged = true;
    } finally {
      this.running = false;
    }
  }

  private plan(activity: ScheduledActivityEntity, claimed: ReadonlySet<string>, now: Date, graceMs: number): PlanStep[] {
    const announced = !activity.requiresApproval || activity.approvedById !== null;
    return planActivity({ ...activity, announced }, claimed, now, graceMs);
  }

  /** Plans again once the lease is held: another instance may have done the step since the first look. */
  private async work(activity: ScheduledActivityEntity, now: Date, graceMs: number): Promise<void> {
    const lease = `activity:${activity.id}`;
    if (!(await this.leases.acquire(lease, now))) return;
    try {
      const current = await this.dataSource.getRepository(ScheduledActivityEntity).findOneBy({ id: activity.id });
      if (!current) return;
      const claimed = await this.notices.claimedKeys([current.id]);
      for (const step of this.plan(current, claimed.get(current.id) ?? new Set(), now, graceMs)) {
        switch (step.kind) {
          case 'reminder':
            if (step.skip) await this.notices.skip(current, 'reminder', noticeKey.reminder(current.revision, step.minutes));
            else await this.notices.publish(current, 'reminder', noticeKey.reminder(current.revision, step.minutes), { minutes: step.minutes });
            break;
          case 'start':
            await this.start(current, now);
            break;
          case 'missed':
            await this.fail(current, `It could not start on time: it was ${Math.round(step.lateMs / 60_000)} minutes late.`, now);
            break;
          case 'end':
            await this.end(current, now);
            break;
          case 'settle':
            await this.settle(current, now);
            break;
        }
      }
    } finally {
      await this.leases.release(lease).catch(() => undefined);
    }
  }

  private async start(activity: ScheduledActivityEntity, now: Date): Promise<void> {
    const repository = this.dataSource.getRepository(ScheduledActivityEntity);
    if (activity.status === 'scheduled') {
      const claimed = await repository.update({ id: activity.id, status: 'scheduled' }, { status: 'in_progress', executedAt: now });
      if (claimed.affected !== 1) return;
    }
    this.upcoming.invalidate();
    await this.notices.publish(activity, 'start', noticeKey.start());
    let result: ActivityResult;
    try {
      result = await this.executor.start(activity);
    } catch (error) {
      await this.fail(activity, error instanceof ActivityFailure ? error.message : 'Unexpected error', now);
      return;
    }
    const finishesNow = !SETTLES.has(activity.type) && activity.endsAt === null;
    await repository.update(
      { id: activity.id },
      { startedAt: now, result: result as never, ...(finishesNow ? { status: 'completed' as const, endedAt: now } : {}) },
    );
    await this.audit.record({ action: 'system:activity-run', outcome: 'success', resourceType: 'system', resourceId: activity.id, actorId: activity.createdById, details: { type: activity.type, outcome: result.outcome ?? null } });
    this.upcoming.invalidate();
  }

  private async end(activity: ScheduledActivityEntity, now: Date): Promise<void> {
    let result: ActivityResult;
    try {
      result = await this.executor.end(activity);
    } catch (error) {
      await this.fail(activity, error instanceof ActivityFailure ? error.message : 'Unexpected error', now);
      return;
    }
    await this.finish(activity, result, now);
  }

  private async settle(activity: ScheduledActivityEntity, now: Date): Promise<void> {
    if (await this.executor.settled(activity)) return this.finish(activity, activity.result ?? { outcome: 'completed' }, now);
    if (activity.startedAt && now.getTime() - activity.startedAt.getTime() > SETTLE_TIMEOUT_MS) await this.fail(activity, 'The servers did not come back in time.', now);
  }

  private async finish(activity: ScheduledActivityEntity, result: ActivityResult, now: Date): Promise<void> {
    const done = await this.dataSource.getRepository(ScheduledActivityEntity).update({ id: activity.id, status: 'in_progress' }, { status: 'completed', endedAt: now, result: result as never });
    if (done.affected !== 1) return;
    await this.notices.publish(activity, 'end', noticeKey.end());
    await this.audit.record({ action: 'system:activity-complete', outcome: 'success', resourceType: 'system', resourceId: activity.id, actorId: activity.createdById, details: { type: activity.type } });
    this.upcoming.invalidate();
  }

  private async fail(activity: ScheduledActivityEntity, reason: string, now: Date): Promise<void> {
    const failed = await this.dataSource
      .getRepository(ScheduledActivityEntity)
      .update({ id: activity.id, status: In(['scheduled', 'in_progress']) }, { status: 'failed', endedAt: now, result: { outcome: 'failed', reason } });
    if (failed.affected !== 1) return;
    this.logger.warn(`Activity ${activity.id} failed: ${reason}`);
    await this.audit.record({ action: 'system:activity-fail', outcome: 'failure', resourceType: 'system', resourceId: activity.id, actorId: activity.createdById, details: { type: activity.type, reason } });
    if (await this.notices.wasAnnounced(activity.id)) await this.notices.publish(activity, 'missed', noticeKey.missed());
    await this.notices.publishFailure(activity, reason);
    this.upcoming.invalidate();
  }
}
