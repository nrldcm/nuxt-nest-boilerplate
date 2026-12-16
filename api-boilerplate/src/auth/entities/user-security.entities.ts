import { Entity, Index, PrimaryColumn } from 'typeorm';
import {
  BooleanColumn,
  DateColumn,
  IdColumn,
  IntColumn,
  JsonColumn,
  StringColumn,
  UpdatedAtColumn,
  UuidColumn,
} from '../../database/columns.js';

export type MfaMethodType = 'sms' | 'email' | 'totp' | 'backup' | 'approve' | 'passkey' | 'inapp';
export type MfaContext = 'login' | 'sensitive';
export type OtpPurpose = 'login' | 'step_up' | 'verify_phone' | 'verify_email';
export type OtpChannel = 'sms' | 'email';

@Entity('otp_challenges')
@Index('ix_otp_challenges_user_purpose', ['userId', 'purpose', 'createdAt'])
@Index('ix_otp_challenges_session', ['sessionId'])
@Index('ix_otp_challenges_destination_created', ['destinationHash', 'createdAt'])
@Index('ix_otp_challenges_expires_at', ['expiresAt'])
@Index('ix_otp_challenges_user_sent', ['userId', 'lastSentAt'])
@Index('ix_otp_challenges_dest_sent', ['destinationHash', 'lastSentAt'])
@Index('ix_otp_challenges_ip_sent', ['ip', 'lastSentAt'])
export class OtpChallengeEntity {
  @IdColumn()
  id: string;

  @UuidColumn({ name: 'user_id' })
  userId: string;

  @UuidColumn({ name: 'session_id', nullable: true })
  sessionId: string | null;

  @StringColumn(20)
  purpose: OtpPurpose;

  @StringColumn(20, { nullable: true })
  context: MfaContext | null;

  @StringColumn(10)
  channel: OtpChannel;

  @StringColumn(64, { name: 'destination_hash' })
  destinationHash: string;

  @StringColumn(64, { name: 'code_hash' })
  codeHash: string;

  @StringColumn(64, { nullable: true })
  ip: string | null;

  @IntColumn({ default: 0 })
  attempts: number;

  @IntColumn({ name: 'max_attempts', default: 5 })
  maxAttempts: number;

  @IntColumn({ name: 'sent_count', default: 1 })
  sentCount: number;

  @DateColumn({ name: 'last_sent_at' })
  lastSentAt: Date;

  @DateColumn({ name: 'expires_at' })
  expiresAt: Date;

  @DateColumn({ name: 'consumed_at', nullable: true })
  consumedAt: Date | null;

  @DateColumn({ name: 'created_at' })
  createdAt: Date;
}

@Entity('mfa_sessions')
@Index('uq_mfa_sessions_token_hash', ['tokenHash'], { unique: true })
@Index('ix_mfa_sessions_user_id', ['userId'])
@Index('ix_mfa_sessions_expires_at', ['expiresAt'])
export class MfaSessionEntity {
  @IdColumn()
  id: string;

  @StringColumn(64, { name: 'token_hash' })
  tokenHash: string;

  @UuidColumn({ name: 'user_id' })
  userId: string;

  @StringColumn(10)
  kind: 'login' | 'step_up';

  @StringColumn(20, { nullable: true })
  context: MfaContext | null;

  @StringColumn(64, { name: 'device_id_hash', nullable: true })
  deviceIdHash: string | null;

  @StringColumn(64, { nullable: true })
  ip: string | null;

  @StringColumn(255, { name: 'user_agent', nullable: true })
  userAgent: string | null;

  @StringColumn(20, { name: 'first_factor', default: 'password' })
  firstFactor: string;

  @IntColumn({ default: 0 })
  attempts: number;

  @DateColumn({ name: 'expires_at' })
  expiresAt: Date;

  @DateColumn({ name: 'completed_at', nullable: true })
  completedAt: Date | null;

  @DateColumn({ name: 'created_at' })
  createdAt: Date;
}

@Entity('user_devices')
@Index('uq_user_devices_user_device', ['userId', 'deviceIdHash'], { unique: true })
@Index('ix_user_devices_user_last_seen', ['userId', 'lastSeenAt'])
export class UserDeviceEntity {
  @IdColumn()
  id: string;

  @UuidColumn({ name: 'user_id' })
  userId: string;

  @StringColumn(64, { name: 'device_id_hash' })
  deviceIdHash: string;

  @StringColumn(120)
  label: string;

  /** Set by the user; sign-ins keep refreshing `label` from the user agent but never touch this. */
  @StringColumn(60, { nullable: true })
  name: string | null;

  @StringColumn(64, { name: 'last_ip', nullable: true })
  lastIp: string | null;

  @DateColumn({ name: 'first_seen_at' })
  firstSeenAt: Date;

  @DateColumn({ name: 'last_seen_at' })
  lastSeenAt: Date;

  @DateColumn({ name: 'trusted_until', nullable: true })
  trustedUntil: Date | null;

  @DateColumn({ name: 'revoked_at', nullable: true })
  revokedAt: Date | null;

  /** The user refuses sign-ins from this device until it is unblocked. */
  @DateColumn({ name: 'blocked_at', nullable: true })
  blockedAt: Date | null;
}

export type NotificationChannelPreferences = { inApp: boolean; email: boolean; sms: boolean };
export type NotificationPreferences = Partial<Record<'security' | 'account' | 'system' | 'app', Partial<NotificationChannelPreferences>>>;

@Entity('user_security_settings')
export class UserSecuritySettingsEntity {
  @PrimaryColumn({ type: 'varchar', length: 36, name: 'user_id' })
  userId: string;

  @JsonColumn({ name: 'mfa_preferences', nullable: true })
  mfaPreferences: Partial<Record<MfaContext, MfaMethodType[]>> | null;

  @JsonColumn({ name: 'notification_preferences', nullable: true })
  notificationPreferences: NotificationPreferences | null;

  @StringColumn(20, { name: 'pending_phone', nullable: true })
  pendingPhone: string | null;

  @BooleanColumn({ name: 'new_device_alerts', default: true })
  newDeviceAlerts: boolean;

  /** The person chose to show a verification code inside the app (method `inapp`). Off until they switch it on. */
  @BooleanColumn({ name: 'inapp_authenticator', default: false })
  inappAuthenticator: boolean;

  @UpdatedAtColumn()
  updatedAt: Date;
}
