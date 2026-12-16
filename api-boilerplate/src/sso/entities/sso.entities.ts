import { Entity, Index } from 'typeorm';
import {
  BooleanColumn,
  CreatedAtColumn,
  DateColumn,
  IdColumn,
  JsonColumn,
  RowVersionColumn,
  StringColumn,
  UpdatedAtColumn,
  UuidColumn,
} from '../../database/columns.js';

export const SSO_CLIENT_TYPES = ['confidential', 'public'] as const;
export type SsoClientType = (typeof SSO_CLIENT_TYPES)[number];

/** An app that signs its users in through this server (OpenID Connect relying party). */
@Entity('sso_clients')
@Index('uq_sso_clients_client_id', ['clientId'], { unique: true })
export class SsoClientEntity {
  @IdColumn()
  id: string;

  /** The public `client_id`: random, never a secret. */
  @StringColumn(64, { name: 'client_id' })
  clientId: string;

  @StringColumn(100)
  name: string;

  @StringColumn(20)
  type: SsoClientType;

  /** SHA-256 (hex) of the secret of a confidential client. The secret itself is shown once and never stored. */
  @StringColumn(64, { name: 'secret_hash', nullable: true, select: false })
  secretHash: string | null;

  @JsonColumn({ name: 'redirect_uris' })
  redirectUris: string[];

  @JsonColumn({ name: 'post_logout_redirect_uris' })
  postLogoutRedirectUris: string[];

  @JsonColumn({ name: 'allowed_scopes' })
  allowedScopes: string[];

  @BooleanColumn({ default: true })
  enabled: boolean;

  @UuidColumn({ name: 'created_by_id', nullable: true })
  createdById: string | null;

  @DateColumn({ name: 'secret_rotated_at', nullable: true })
  secretRotatedAt: Date | null;

  @CreatedAtColumn()
  createdAt: Date;

  @UpdatedAtColumn()
  updatedAt: Date;

  @RowVersionColumn()
  rowVersion: number;
}

/** A one-time authorization code. Only its hash is stored; it is spent by one conditional UPDATE. */
@Entity('sso_authorization_codes')
@Index('uq_sso_authorization_codes_code_hash', ['codeHash'], { unique: true })
@Index('ix_sso_authorization_codes_expires_at', ['expiresAt'])
export class SsoAuthorizationCodeEntity {
  @IdColumn()
  id: string;

  @StringColumn(64, { name: 'code_hash' })
  codeHash: string;

  @StringColumn(64, { name: 'client_id' })
  clientId: string;

  @UuidColumn({ name: 'user_id' })
  userId: string;

  /** The sign-in on this server the code was made from (`sid` of the user's own session). */
  @StringColumn(36, { name: 'session_id', nullable: true })
  sessionId: string | null;

  @StringColumn(1024, { name: 'redirect_uri' })
  redirectUri: string;

  @StringColumn(64, { name: 'code_challenge' })
  codeChallenge: string;

  @StringColumn(255, { nullable: true })
  nonce: string | null;

  @StringColumn(512)
  scope: string;

  @DateColumn({ name: 'auth_time' })
  authTime: Date;

  @StringColumn(20, { name: 'auth_method' })
  authMethod: string;

  @StringColumn(10, { name: 'mfa_method', nullable: true })
  mfaMethod: string | null;

  @DateColumn({ name: 'expires_at' })
  expiresAt: Date;

  @DateColumn({ name: 'used_at', nullable: true })
  usedAt: Date | null;

  /** The session the code was exchanged for, so a replayed code can end it. */
  @StringColumn(36, { name: 'issued_session_id', nullable: true })
  issuedSessionId: string | null;

  @DateColumn({ name: 'created_at' })
  createdAt: Date;
}
