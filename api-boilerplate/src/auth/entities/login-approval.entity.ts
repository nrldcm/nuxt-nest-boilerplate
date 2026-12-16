import { Entity, Index } from 'typeorm';
import { DateColumn, IdColumn, IntColumn, StringColumn, UuidColumn } from '../../database/columns.js';

export const APPROVAL_STATUSES = ['pending', 'approved', 'denied', 'blocked', 'expired'] as const;
export type ApprovalStatus = (typeof APPROVAL_STATUSES)[number];

/**
 * "Approve on another device": a request, shown on a device where the user is already signed in, to let one
 * sign-in (or one step-up) through. It belongs to one MFA session, lives two minutes and works once.
 * The 6-digit code is never stored: the table keeps only its keyed hash.
 */
@Entity('login_approvals')
@Index('ix_login_approvals_mfa_session', ['mfaSessionId'])
@Index('ix_login_approvals_user_status', ['userId', 'status', 'expiresAt'])
@Index('ix_login_approvals_user_created', ['userId', 'createdAt'])
@Index('ix_login_approvals_ip_created', ['ip', 'createdAt'])
@Index('ix_login_approvals_expires_at', ['expiresAt'])
export class LoginApprovalEntity {
  @IdColumn()
  id: string;

  @UuidColumn({ name: 'user_id' })
  userId: string;

  @UuidColumn({ name: 'mfa_session_id' })
  mfaSessionId: string;

  @StringColumn(10)
  kind: 'login' | 'step_up';

  @StringColumn(10)
  status: ApprovalStatus;

  /** The 2-digit number the signing-in screen shows; the approving device must pick it out of three. */
  @IntColumn({ name: 'match_number' })
  matchNumber: number;

  @StringColumn(64, { name: 'code_hash' })
  codeHash: string;

  /** Step-up only: what the asking device wants to do (a key of STEP_UP_ACTION_LABELS). Null for a sign-in and for an unknown action. */
  @StringColumn(64, { nullable: true })
  action: string | null;

  /** Step-up only: one line about this request, written by the feature that owns the action (see step-up-summary.ts). Null when there is none. */
  @StringColumn(160, { nullable: true })
  summary: string | null;

  @StringColumn(64, { name: 'device_id_hash', nullable: true })
  deviceIdHash: string | null;

  @StringColumn(255, { name: 'user_agent', nullable: true })
  userAgent: string | null;

  @StringColumn(64, { nullable: true })
  ip: string | null;

  @StringColumn(2, { nullable: true })
  country: string | null;

  @StringColumn(100, { nullable: true })
  region: string | null;

  @StringColumn(100, { nullable: true })
  city: string | null;

  /** Step-up only: the session that is asking, which can never approve its own request. */
  @UuidColumn({ name: 'requester_session_id', nullable: true })
  requesterSessionId: string | null;

  /** The session that decided; null when the code was typed on the signing-in screen, or nobody decided. */
  @UuidColumn({ name: 'decided_by_session_id', nullable: true })
  decidedBySessionId: string | null;

  @DateColumn({ name: 'decided_at', nullable: true })
  decidedAt: Date | null;

  @DateColumn({ name: 'created_at' })
  createdAt: Date;

  @DateColumn({ name: 'expires_at' })
  expiresAt: Date;

  /** Set when an approval was used to finish the sign-in: it works once. */
  @DateColumn({ name: 'consumed_at', nullable: true })
  consumedAt: Date | null;
}
