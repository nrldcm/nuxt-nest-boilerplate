import { Entity, Index } from 'typeorm';
import { DateColumn, IdColumn, IntColumn, StringColumn, UuidColumn } from '../../database/columns.js';

export const SESSION_END_REASONS = [
  'logout',
  'revoked_by_user',
  'revoked_by_admin',
  'expired',
  'password_changed',
  'mfa_reset',
  'refresh_reuse',
  'suspended',
] as const;
export type SessionEndReason = (typeof SESSION_END_REASONS)[number];

export const SESSION_DEVICE_TYPES = ['desktop', 'mobile', 'tablet', 'other'] as const;
export type SessionDeviceType = (typeof SESSION_DEVICE_TYPES)[number];

/** One sign-in on one device: a refresh-token family. `id` is the `sid` claim of its access tokens. */
@Entity('user_sessions')
@Index('uq_user_sessions_family_id', ['familyId'], { unique: true })
@Index('ix_user_sessions_user_ended_seen', ['userId', 'endedAt', 'lastSeenAt'])
@Index('ix_user_sessions_last_seen_at', ['lastSeenAt'])
export class UserSessionEntity {
  @IdColumn()
  id: string;

  @UuidColumn({ name: 'user_id' })
  userId: string;

  @StringColumn(128, { name: 'family_id' })
  familyId: string;

  @StringColumn(64, { name: 'device_id_hash', nullable: true })
  deviceIdHash: string | null;

  @StringColumn(255, { name: 'user_agent', nullable: true })
  userAgent: string | null;

  @StringColumn(40)
  browser: string;

  @StringColumn(40)
  os: string;

  @StringColumn(10, { name: 'device_type' })
  deviceType: SessionDeviceType;

  @StringColumn(64, { name: 'ip_first', nullable: true })
  ipFirst: string | null;

  @StringColumn(64, { name: 'ip_last', nullable: true })
  ipLast: string | null;

  @StringColumn(2, { nullable: true })
  country: string | null;

  @StringColumn(100, { nullable: true })
  region: string | null;

  @StringColumn(100, { nullable: true })
  city: string | null;

  @StringColumn(20, { name: 'auth_method' })
  authMethod: string;

  @StringColumn(10, { name: 'mfa_method', nullable: true })
  mfaMethod: string | null;

  /** The `client_id` of the single sign-on app this session was issued to; null for a sign-in to this server itself. */
  @StringColumn(64, { name: 'client_id', nullable: true })
  clientId: string | null;

  /** The last 30-second step of the in-app code this session showed that was used to confirm something. A code works once. */
  @IntColumn({ name: 'inapp_used_step', nullable: true })
  inappUsedStep: number | null;

  @DateColumn({ name: 'created_at' })
  createdAt: Date;

  @DateColumn({ name: 'last_seen_at' })
  lastSeenAt: Date;

  @DateColumn({ name: 'last_active_at' })
  lastActiveAt: Date;

  /** When the refresh token of the family stops working unless it is rotated before. */
  @DateColumn({ name: 'expires_at' })
  expiresAt: Date;

  @DateColumn({ name: 'ended_at', nullable: true })
  endedAt: Date | null;

  @StringColumn(20, { name: 'end_reason', nullable: true })
  endReason: SessionEndReason | null;
}
