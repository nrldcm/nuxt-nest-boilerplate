import { Entity, Index } from 'typeorm';
import { CreatedAtColumn, DateColumn, IdColumn, JsonColumn, StringColumn, UuidColumn } from '../../database/columns.js';
import type { NotificationSeverity } from '../../notifications/entities/user-notification.entity.js';
import type { ActivityAudience, ExtraChannel } from './scheduled-activity.entity.js';

export const NOTICE_STATES = ['sending', 'delivered', 'skipped'] as const;
export type NoticeState = (typeof NOTICE_STATES)[number];

@Entity('activity_notices')
@Index('uq_activity_notices_key', ['activityId', 'noticeKey'], { unique: true })
@Index('ix_activity_notices_state', ['state', 'createdAt'])
export class ActivityNoticeEntity {
  @IdColumn()
  id: string;

  @UuidColumn({ name: 'activity_id' })
  activityId: string;

  @StringColumn(40, { name: 'notice_key' })
  noticeKey: string;

  @StringColumn(20)
  kind: string;

  @StringColumn(10)
  severity: NotificationSeverity;

  @StringColumn(200)
  title: string;

  @StringColumn(1000)
  body: string;

  @JsonColumn()
  audience: ActivityAudience;

  @JsonColumn()
  channels: ExtraChannel[];

  @StringColumn(10)
  state: NoticeState;

  @CreatedAtColumn()
  createdAt: Date;

  @DateColumn({ name: 'delivered_at', nullable: true })
  deliveredAt: Date | null;
}
