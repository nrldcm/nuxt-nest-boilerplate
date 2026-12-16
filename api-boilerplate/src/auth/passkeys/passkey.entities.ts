import { Entity, Index } from 'typeorm';
import { BigIntColumn, BooleanColumn, DateColumn, IdColumn, StringColumn, TextColumn, UuidColumn } from '../../database/columns.js';

export type PasskeyPurpose = 'register' | 'login' | 'mfa' | 'step_up';

/** A passkey (WebAuthn credential) of one person. Several per account. */
@Entity('passkeys')
@Index('uq_passkeys_credential_id', ['credentialId'], { unique: true })
@Index('ix_passkeys_user_id', ['userId'])
export class PasskeyEntity {
  @IdColumn()
  id: string;

  @UuidColumn({ name: 'user_id' })
  userId: string;

  /** The credential id the browser sends, base64url. Unique across all accounts. */
  @StringColumn(512, { name: 'credential_id' })
  credentialId: string;

  /**
   * Opaque random value (base64url) the authenticator keeps next to the passkey and returns on a sign-in without an
   * email. It is the same for every passkey of one person and never derived from the email or the user id.
   */
  @StringColumn(64, { name: 'user_handle' })
  userHandle: string;

  /** The COSE public key, base64url. */
  @TextColumn({ name: 'public_key' })
  publicKey: string;

  /** The use counter the authenticator last reported; a sign-in that does not raise it is refused. */
  @BigIntColumn({ default: 0 })
  counter: number;

  /** Comma-separated hints such as `internal,hybrid`. */
  @StringColumn(100, { nullable: true })
  transports: string | null;

  @StringColumn(20, { name: 'device_type' })
  deviceType: 'singleDevice' | 'multiDevice';

  @BooleanColumn({ name: 'backed_up', default: false })
  backedUp: boolean;

  @StringColumn(60)
  name: string;

  @DateColumn({ name: 'created_at' })
  createdAt: Date;

  @DateColumn({ name: 'last_used_at', nullable: true })
  lastUsedAt: Date | null;
}

/**
 * The value a passkey ceremony must sign. Made when the options are handed out, spent by the first answer (right or
 * wrong), short lived, and tied to what started it: the sign-in screen's ticket, the half-finished sign-in (or
 * step-up), or the session that adds a passkey.
 */
@Entity('passkey_challenges')
@Index('ix_passkey_challenges_binding', ['purpose', 'binding'])
@Index('ix_passkey_challenges_expires_at', ['expiresAt'])
export class PasskeyChallengeEntity {
  @IdColumn()
  id: string;

  @StringColumn(10)
  purpose: PasskeyPurpose;

  /** The ticket hash (sign-in), the MFA session id (second factor, step-up) or the user session id (registration). */
  @StringColumn(64)
  binding: string;

  @UuidColumn({ name: 'user_id', nullable: true })
  userId: string | null;

  /** base64url of 32 random bytes, as the browser receives it. */
  @StringColumn(128)
  challenge: string;

  /** Registration only: the opaque handle the new passkey will carry (the person's existing one, or a new random one). */
  @StringColumn(64, { name: 'user_handle', nullable: true })
  userHandle: string | null;

  @DateColumn({ name: 'created_at' })
  createdAt: Date;

  @DateColumn({ name: 'expires_at' })
  expiresAt: Date;
}
