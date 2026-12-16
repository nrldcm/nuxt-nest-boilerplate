import { Entity, Index } from 'typeorm';
import { DateColumn, IdColumn, JsonColumn, StringColumn, UuidColumn } from '../../database/columns.js';
import { TextColumn } from './text-column.js';

/** `app` is for messages that a single sign-on app sends to the person it is signed in for (see sso/app-notifications.service.ts). */
export const NOTIFICATION_CATEGORIES = ['security', 'account', 'system', 'app'] as const;
export type NotificationCategory = (typeof NOTIFICATION_CATEGORIES)[number];
export const NOTIFICATION_SEVERITIES = ['info', 'warning', 'critical'] as const;
export type NotificationSeverity = (typeof NOTIFICATION_SEVERITIES)[number];

export interface NotificationDetails {
  occurredAt: string;
  requestId?: string;
  auditId?: string;
  device?: { browser: string; os: string; type: string; label: string };
  ip?: string;
  actor?: { name: string; role: string };
  changes?: Record<string, unknown>;
  attempts?: { count: number; firstAt: string; lastAt: string; recent: { at: string; ip?: string; device?: string }[] };
  actions: string[];
}

@Entity('user_notifications')
@Index('ix_user_notifications_user_box', ['userId', 'archivedAt', 'readAt', 'createdAt'])
@Index('ix_user_notifications_counts', ['userId', 'archivedAt', 'readAt', 'severity', 'category'])
@Index('ix_user_notifications_user_created', ['userId', 'createdAt'])
@Index('ix_user_notifications_created_at', ['createdAt'])
export class UserNotificationEntity {
  @IdColumn()
  id: string;

  @UuidColumn({ name: 'user_id' })
  userId: string;

  @StringColumn(10)
  category: NotificationCategory;

  @StringColumn(60)
  type: string;

  @StringColumn(10)
  severity: NotificationSeverity;

  @StringColumn(200)
  title: string;

  @StringColumn(1000)
  body: string;

  @JsonColumn({ nullable: true })
  details: NotificationDetails | null;

  @DateColumn({ name: 'read_at', nullable: true })
  readAt: Date | null;

  @DateColumn({ name: 'archived_at', nullable: true })
  archivedAt: Date | null;

  @DateColumn({ name: 'created_at' })
  createdAt: Date;
}
