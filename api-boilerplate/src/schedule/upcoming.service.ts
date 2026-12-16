import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { In, LessThanOrEqual, type DataSource } from 'typeorm';
import { renderBanner } from './activity-messages.js';
import { contextOf } from './notice.service.js';
import { ScheduledActivityEntity } from './entities/scheduled-activity.entity.js';
import { ScheduleSchema } from './schedule-schema.js';
import type { UpcomingItem } from './schedule.schemas.js';

const KIND = { restart: 'update', update: 'update', config_change: 'update', maintenance: 'maintenance', feature_downtime: 'feature', custom: 'notice' } as const;
const WINDOW_MS = 72 * 3600_000;
const CACHE_MS = 10_000;
const MAX_ITEMS = 20;

interface Cached {
  at: number;
  rows: ScheduledActivityEntity[];
}

/** The activities the banner on every page announces. Only what is already announced is listed. */
@Injectable()
export class UpcomingService {
  private cached?: Cached;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly schema: ScheduleSchema,
  ) {}

  invalidate(): void {
    this.cached = undefined;
  }

  /** `roles` is null for a visitor who is not signed in: they only see what is meant for everyone. */
  async forRoles(roles: readonly string[] | null, now = new Date()): Promise<UpcomingItem[]> {
    if (!(await this.schema.ready())) return [];
    const rows = await this.load(now);
    return rows
      .filter((row) => (!row.requiresApproval || row.approvedById) && (row.audience === 'all' || (roles !== null && row.audience.some((role) => roles.includes(role)))))
      .filter((row) => row.status === 'in_progress' || row.startsAt.getTime() - now.getTime() <= WINDOW_MS)
      .slice(0, MAX_ITEMS)
      .map((row) => {
        const banner = renderBanner(contextOf(row), row.status);
        return {
          id: row.id,
          kind: KIND[row.type],
          title: banner.title,
          message: banner.message,
          startsAt: row.startsAt.toISOString(),
          endsAt: row.endsAt?.toISOString() ?? null,
          timezone: row.timezone,
          impact: row.impact,
          status: row.status as 'scheduled' | 'in_progress',
        };
      });
  }

  private async load(now: Date): Promise<ScheduledActivityEntity[]> {
    if (this.cached && now.getTime() - this.cached.at < CACHE_MS && this.cached.at <= now.getTime()) return this.cached.rows;
    const rows = await this.dataSource.getRepository(ScheduledActivityEntity).find({
      where: [
        { status: 'scheduled', startsAt: LessThanOrEqual(new Date(now.getTime() + WINDOW_MS)) },
        { status: In(['in_progress']) },
      ],
      order: { startsAt: 'ASC' },
      take: 100,
    });
    this.cached = { at: now.getTime(), rows };
    return rows;
  }
}
