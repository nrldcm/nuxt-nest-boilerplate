import { Entity, Index } from 'typeorm';
import { CreatedAtColumn, DateColumn, IdColumn, IntColumn, JsonColumn, StringColumn, UuidColumn } from '../../database/columns.js';
import { TextColumn } from './text-column.js';

export type NotificationChannel = 'email' | 'sms';
export type OutboxStatus = 'pending' | 'sent' | 'failed';

@Entity('notification_outbox')
@Index('ix_notification_outbox_status_next', ['status', 'nextAttemptAt'])
@Index('ix_notification_outbox_created_at', ['createdAt'])
export class NotificationOutboxEntity {
  @IdColumn()
  id: string;

  @StringColumn(10)
  channel: NotificationChannel;

  @StringColumn(50)
  template: string;

  @StringColumn(320)
  recipient: string;

  @UuidColumn({ name: 'user_id', nullable: true })
  userId: string | null;

  @StringColumn(255, { nullable: true })
  subject: string | null;

  @TextColumn({ nullable: true })
  body: string | null;

  @JsonColumn({ nullable: true })
  payload: Record<string, unknown> | null;

  @StringColumn(10)
  status: OutboxStatus;

  @StringColumn(20, { nullable: true })
  provider: string | null;

  @IntColumn({ default: 0 })
  attempts: number;

  @StringColumn(500, { name: 'last_error', nullable: true })
  lastError: string | null;

  @DateColumn({ name: 'next_attempt_at', nullable: true })
  nextAttemptAt: Date | null;

  @CreatedAtColumn()
  createdAt: Date;

  @DateColumn({ name: 'sent_at', nullable: true })
  sentAt: Date | null;
}
