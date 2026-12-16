import { Entity, Index } from 'typeorm';
import { DateColumn, IdColumn, StringColumn, UuidColumn } from '../../database/columns.js';

@Entity('password_reset_tokens')
@Index('uq_password_reset_tokens_hash', ['tokenHash'], { unique: true })
@Index('ix_password_reset_tokens_user_id', ['userId'])
@Index('ix_password_reset_tokens_expires_at', ['expiresAt'])
export class PasswordResetTokenEntity {
  @IdColumn()
  id: string;

  @UuidColumn({ name: 'user_id' })
  userId: string;

  @StringColumn(64, { name: 'token_hash' })
  tokenHash: string;

  @DateColumn({ name: 'expires_at' })
  expiresAt: Date;

  @DateColumn({ name: 'used_at', nullable: true })
  usedAt: Date | null;

  @StringColumn(64, { name: 'requested_ip', nullable: true })
  requestedIp: string | null;

  @DateColumn({ name: 'created_at' })
  createdAt: Date;
}

@Entity('email_verification_tokens')
@Index('uq_email_verification_tokens_hash', ['tokenHash'], { unique: true })
@Index('ix_email_verification_tokens_user_id', ['userId'])
@Index('ix_email_verification_tokens_expires_at', ['expiresAt'])
export class EmailVerificationTokenEntity {
  @IdColumn()
  id: string;

  @UuidColumn({ name: 'user_id' })
  userId: string;

  @StringColumn(64, { name: 'token_hash' })
  tokenHash: string;

  @DateColumn({ name: 'expires_at' })
  expiresAt: Date;

  @DateColumn({ name: 'used_at', nullable: true })
  usedAt: Date | null;

  @StringColumn(64, { name: 'requested_ip', nullable: true })
  requestedIp: string | null;

  @DateColumn({ name: 'created_at' })
  createdAt: Date;
}

@Entity('account_recovery_requests')
@Index('ix_account_recovery_requests_user_id', ['userId'])
@Index('ix_account_recovery_requests_status_created', ['status', 'createdAt'])
export class AccountRecoveryRequestEntity {
  @IdColumn()
  id: string;

  @UuidColumn({ name: 'user_id' })
  userId: string;

  @StringColumn(10)
  status: 'open' | 'approved' | 'rejected' | 'expired';

  @StringColumn(1000)
  reason: string;

  @StringColumn(64, { name: 'requested_ip', nullable: true })
  requestedIp: string | null;

  @UuidColumn({ name: 'decided_by_id', nullable: true })
  decidedById: string | null;

  @DateColumn({ name: 'decided_at', nullable: true })
  decidedAt: Date | null;

  @DateColumn({ name: 'created_at' })
  createdAt: Date;
}
