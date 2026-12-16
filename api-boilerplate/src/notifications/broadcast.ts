import type { NotificationCategory, NotificationSeverity } from './entities/user-notification.entity.js';

export type BroadcastAudience = 'all' | readonly string[];

/** One message for many users: everyone, or the holders of the listed roles. */
export interface BroadcastDraft {
  /** Becomes the notification `type`. Unique per message, so a retry can skip the users already notified. */
  type: string;
  audience: BroadcastAudience;
  category: NotificationCategory;
  severity: NotificationSeverity;
  title: string;
  body: string;
  /** Sent in addition to the in-app notification, when the organization allows the channel. */
  extraChannels?: readonly ('email' | 'sms')[];
  actions?: readonly string[];
  changes?: Record<string, unknown>;
  occurredAt?: Date;
  /** Skip users who already have a notification of this type: set when delivery is resumed. */
  resume?: boolean;
}

export interface BroadcastResult {
  inApp: number;
  email: number;
  sms: number;
}
