import { Entity, Index } from 'typeorm';
import { BooleanColumn, DateColumn, IdColumn, StringColumn, UuidColumn } from '../../../database/columns.js';

export type OAuthProviderName = 'google' | 'facebook';

@Entity('user_identities')
@Index('uq_user_identities_provider_subject', ['provider', 'subject'], { unique: true })
@Index('ix_user_identities_user_id', ['userId'])
export class UserIdentityEntity {
  @IdColumn()
  id: string;

  @UuidColumn({ name: 'user_id' })
  userId: string;

  @StringColumn(20)
  provider: OAuthProviderName;

  @StringColumn(255)
  subject: string;

  @StringColumn(320, { nullable: true })
  email: string | null;

  @BooleanColumn({ name: 'email_verified', default: false })
  emailVerified: boolean;

  @DateColumn({ name: 'created_at' })
  createdAt: Date;

  @DateColumn({ name: 'last_used_at', nullable: true })
  lastUsedAt: Date | null;
}

@Entity('oauth_states')
@Index('uq_oauth_states_state_hash', ['stateHash'], { unique: true })
@Index('ix_oauth_states_expires_at', ['expiresAt'])
export class OAuthStateEntity {
  @IdColumn()
  id: string;

  @StringColumn(64, { name: 'state_hash' })
  stateHash: string;

  @StringColumn(20)
  provider: OAuthProviderName;

  @StringColumn(512, { name: 'code_verifier' })
  codeVerifier: string;

  @StringColumn(128, { nullable: true })
  nonce: string | null;

  @StringColumn(1024, { name: 'redirect_uri' })
  redirectUri: string;

  @StringColumn(10)
  intent: 'login' | 'link';

  @UuidColumn({ name: 'user_id', nullable: true })
  userId: string | null;

  @DateColumn({ name: 'expires_at' })
  expiresAt: Date;

  @DateColumn({ name: 'used_at', nullable: true })
  usedAt: Date | null;

  @DateColumn({ name: 'created_at' })
  createdAt: Date;
}
