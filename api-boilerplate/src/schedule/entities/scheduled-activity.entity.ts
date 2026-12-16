import { Entity, Index } from 'typeorm';
import { BooleanColumn, CreatedAtColumn, DateColumn, IdColumn, IntColumn, JsonColumn, StringColumn, UpdatedAtColumn, UuidColumn } from '../../database/columns.js';

export const ACTIVITY_TYPES = ['restart', 'maintenance', 'feature_downtime', 'config_change', 'update', 'custom'] as const;
export type ActivityType = (typeof ACTIVITY_TYPES)[number];
export const ACTIVITY_STATUSES = ['scheduled', 'in_progress', 'completed', 'cancelled', 'failed'] as const;
export type ActivityStatus = (typeof ACTIVITY_STATUSES)[number];
export const ACTIVITY_IMPACTS = ['none', 'slow', 'partial', 'unavailable'] as const;
export type ActivityImpact = (typeof ACTIVITY_IMPACTS)[number];
export const EXTRA_CHANNELS = ['email', 'sms'] as const;
export type ExtraChannel = (typeof EXTRA_CHANNELS)[number];

export type ActivityAudience = 'all' | string[];

export interface ActivityPayload {
  service?: 'api' | 'web';
  mode?: 'rolling' | 'all';
  features?: string[];
  version?: number;
  restart?: 'rolling' | 'all' | 'none';
}

/** What the runner recorded; never holds secrets. */
export interface ActivityResult {
  outcome?: string;
  reason?: string;
  restartRequestId?: string;
  configVersion?: number | null;
  previous?: Record<string, unknown>;
}

@Entity('scheduled_activities')
@Index('ix_scheduled_activities_status_starts', ['status', 'startsAt'])
@Index('ix_scheduled_activities_starts', ['startsAt'])
export class ScheduledActivityEntity {
  @IdColumn()
  id: string;

  @StringColumn(20)
  type: ActivityType;

  @StringColumn(200)
  title: string;

  @DateColumn({ name: 'starts_at' })
  startsAt: Date;

  @DateColumn({ name: 'ends_at', nullable: true })
  endsAt: Date | null;

  @StringColumn(64)
  timezone: string;

  @JsonColumn()
  payload: ActivityPayload;

  @JsonColumn()
  audience: ActivityAudience;

  @StringColumn(12)
  impact: ActivityImpact;

  @JsonColumn()
  affected: string[];

  @StringColumn(500, { nullable: true })
  message: string | null;

  @JsonColumn()
  channels: ExtraChannel[];

  @JsonColumn()
  reminders: number[];

  @StringColumn(12)
  status: ActivityStatus;

  @UuidColumn({ name: 'created_by_id', nullable: true })
  createdById: string | null;

  @BooleanColumn({ name: 'requires_approval' })
  requiresApproval: boolean;

  @UuidColumn({ name: 'approved_by_id', nullable: true })
  approvedById: string | null;

  @DateColumn({ name: 'approved_at', nullable: true })
  approvedAt: Date | null;

  @StringColumn(500, { name: 'cancelled_reason', nullable: true })
  cancelledReason: string | null;

  /** Bumped by every reschedule; part of the notice keys so each move can be announced once. */
  @IntColumn()
  revision: number;

  /** When the schedule was last set or moved: reminders that were already due by then are never sent. */
  @DateColumn({ name: 'scheduled_at' })
  scheduledAt: Date;

  @DateColumn({ name: 'executed_at', nullable: true })
  executedAt: Date | null;

  @DateColumn({ name: 'started_at', nullable: true })
  startedAt: Date | null;

  @DateColumn({ name: 'ended_at', nullable: true })
  endedAt: Date | null;

  @JsonColumn({ nullable: true })
  result: ActivityResult | null;

  @CreatedAtColumn()
  createdAt: Date;

  @UpdatedAtColumn()
  updatedAt: Date;
}
