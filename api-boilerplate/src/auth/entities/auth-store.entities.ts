import { Entity, Index, PrimaryColumn } from 'typeorm';
import {
  BooleanColumn,
  DateColumn,
  IdColumn,
  IntColumn,
  JsonColumn,
  StringColumn,
} from '../../database/columns.js';

const KeyColumn = (name?: string) => PrimaryColumn({ type: 'varchar', length: 128, ...(name ? { name } : {}) });
const UserIdColumn = () => StringColumn(64, { name: 'user_id' });

@Entity('refresh_tokens')
@Index('ix_refresh_tokens_family_id', ['familyId'])
@Index('ix_refresh_tokens_user_id', ['userId'])
@Index('ix_refresh_tokens_family_expires_at', ['familyExpiresAt'])
export class RefreshTokenEntity {
  @KeyColumn()
  id: string;

  @StringColumn(128, { name: 'family_id' })
  familyId: string;

  @UserIdColumn()
  userId: string;

  @DateColumn({ name: 'created_at' })
  createdAt: Date;

  @DateColumn({ name: 'expires_at' })
  expiresAt: Date;

  @DateColumn({ name: 'family_expires_at' })
  familyExpiresAt: Date;

  @DateColumn({ name: 'used_at', nullable: true })
  usedAt: Date | null;

  @JsonColumn({ nullable: true })
  claims: Record<string, any> | null;
}

@Entity('refresh_token_revocations')
@Index('ix_refresh_token_revocations_expires_at', ['expiresAt'])
export class RefreshTokenRevocationEntity {
  @KeyColumn('family_id')
  familyId: string;

  @UserIdColumn()
  userId: string;

  @DateColumn({ name: 'revoked_at' })
  revokedAt: Date;

  @DateColumn({ name: 'expires_at' })
  expiresAt: Date;
}

@Entity('mfa_totp')
export class MfaTotpEntity {
  @PrimaryColumn({ type: 'varchar', length: 64, name: 'user_id' })
  userId: string;

  @StringColumn(1024)
  secret: string;

  @BooleanColumn()
  confirmed: boolean;

  @StringColumn(1024, { name: 'pending_secret', nullable: true })
  pendingSecret: string | null;

  @IntColumn({ name: 'last_used_step', nullable: true })
  lastUsedStep: number | null;
}

@Entity('mfa_recovery_codes')
@Index('uq_mfa_recovery_codes_user_hash', ['userId', 'hash'], { unique: true })
export class MfaRecoveryCodeEntity {
  @IdColumn()
  id: string;

  @UserIdColumn()
  userId: string;

  @StringColumn(255)
  hash: string;
}

@Entity('mfa_failures')
@Index('ix_mfa_failures_user_at', ['userId', 'at'])
export class MfaFailureEntity {
  @IdColumn()
  id: string;

  @UserIdColumn()
  userId: string;

  @DateColumn()
  at: Date;
}

export const AUTH_STORE_ENTITIES = [
  RefreshTokenEntity,
  RefreshTokenRevocationEntity,
  MfaTotpEntity,
  MfaRecoveryCodeEntity,
  MfaFailureEntity,
];
