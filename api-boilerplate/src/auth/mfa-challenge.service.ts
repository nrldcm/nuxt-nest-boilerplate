import { Injectable } from '@nestjs/common';
import { MfaService } from '@nestjs/authentication';
import type { AuthenticationResponseJSON } from '@simplewebauthn/server';
import { InjectDataSource } from '@nestjs/typeorm';
import { In, IsNull, MoreThan, type DataSource } from 'typeorm';
import { AuditService } from '../audit/audit.service.js';
import { randomToken, sha256Hex } from '../common/crypto/secrets.js';
import { ApiException } from '../common/http/api-exception.js';
import { newId } from '../database/columns.js';
import { maskEmail, maskPhone } from '../notifications/phone.js';
import { FeatureDisabledException } from '../settings/feature.js';
import { SettingsService } from '../settings/settings.service.js';
import type { MfaContext, MfaMethodType } from '../settings/settings.schemas.js';
import { UserEntity } from '../users/entities/user.entity.js';
import { MfaSessionEntity } from './entities/user-security.entities.js';
import { LockoutService } from './lockout.service.js';
import { ApprovalsService, MFA_SESSION_LOCKED_ATTEMPTS, type ApprovalPoll, type ApprovalRequester } from './approvals.service.js';
import { InAppAuthenticatorService } from './inapp-authenticator.service.js';
import { MfaMethodsService, type MethodDescriptor } from './mfa-methods.service.js';
import { OtpService } from './otp.service.js';
import { PasskeysService } from './passkeys/passkeys.service.js';
import type { DeviceInfo } from './identity-ports.js';

export const MFA_SESSION_TTL_SECONDS = 300;
export const MFA_SESSION_MAX_ATTEMPTS = 5;
/** Half-finished checks one person can have open at a time (tabs, devices). A new one ends the oldest. */
export const MFA_OPEN_SESSIONS_PER_USER = 5;

const invalidSession = () => new ApiException(401, 'mfa_invalid', 'Invalid or expired verification session');
const invalidCode = (code: 'mfa_invalid' | 'otp_expired' = 'mfa_invalid') =>
  new ApiException(401, code, code === 'otp_expired' ? 'The code expired, request a new one' : 'Invalid or expired code');

/** `rememberDeviceDays` tells the sign-in screen whether, and for how long, this device can be trusted. */
export const mfaRequired = (mfaToken: string, methods: MethodDescriptor[], rememberDeviceDays: number) =>
  new ApiException(401, 'mfa_required', 'A second factor is required', { extra: { mfaToken, methods, rememberDeviceDays } });

export interface CreateSessionInput {
  userId: string;
  kind: 'login' | 'step_up';
  context?: MfaContext | null;
  device?: Pick<DeviceInfo, 'ip' | 'userAgent'> & { deviceIdHash?: string | null };
  firstFactor?: string;
}

/** Half-finished logins and step-ups (`mfa_sessions`), and the challenge/verify steps that finish them. */
@Injectable()
export class MfaChallengeService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly methods: MfaMethodsService,
    private readonly otp: OtpService,
    private readonly mfa: MfaService,
    private readonly lockout: LockoutService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly approvals: ApprovalsService,
    private readonly passkeys: PasskeysService,
    private readonly inapp: InAppAuthenticatorService,
  ) {}

  private get sessions() {
    return this.dataSource.getRepository(MfaSessionEntity);
  }

  async createSession(input: CreateSessionInput): Promise<string> {
    const token = randomToken(32);
    const now = new Date();
    await this.sessions.insert({
      id: newId(),
      tokenHash: sha256Hex(token),
      userId: input.userId,
      kind: input.kind,
      context: input.context ?? null,
      deviceIdHash: input.device?.deviceIdHash ?? null,
      ip: input.device?.ip ?? null,
      userAgent: input.device?.userAgent?.slice(0, 255) ?? null,
      firstFactor: input.firstFactor ?? 'password',
      attempts: 0,
      expiresAt: new Date(now.getTime() + MFA_SESSION_TTL_SECONDS * 1000),
      completedAt: null,
      createdAt: now,
    });
    await this.closeOldest(input.userId, input.kind, now);
    return token;
  }

  private async closeOldest(userId: string, kind: 'login' | 'step_up', now: Date): Promise<void> {
    const open = await this.sessions.find({
      select: { id: true },
      where: { userId, kind, completedAt: IsNull(), expiresAt: MoreThan(now) },
      order: { createdAt: 'DESC', id: 'DESC' },
      skip: MFA_OPEN_SESSIONS_PER_USER,
      take: 50,
    });
    if (open.length > 0) await this.sessions.update({ id: In(open.map((row) => row.id)) }, { expiresAt: now });
  }

  async findSession(mfaToken: string, kind?: 'login' | 'step_up'): Promise<MfaSessionEntity | null> {
    if (typeof mfaToken !== 'string' || mfaToken.length < 20 || mfaToken.length > 128) return null;
    const session = await this.sessions.findOne({
      where: { tokenHash: sha256Hex(mfaToken), completedAt: IsNull(), expiresAt: MoreThan(new Date()) },
    });
    return session && (!kind || session.kind === kind) ? session : null;
  }

  private contextOf(session: MfaSessionEntity): MfaContext {
    return session.kind === 'login' ? 'login' : (session.context ?? 'sensitive');
  }

  /** `availability: 'listing'` skips the check that another session could answer (a request that already exists needs none). */
  private async requireMethod(session: MfaSessionEntity, method: MfaMethodType, availability: 'check' | 'listing' = 'check', asker?: ApprovalRequester): Promise<void> {
    const feature = await this.settings.featureState(`mfa.${method}`);
    if (!feature.enabled) throw new FeatureDisabledException(`mfa.${method}`, feature);
    // `approve` and `inapp` depend on the person's other sessions: they are listed only with a requester (or as a listing).
    const approve = method !== 'approve' && method !== 'inapp' ? null : availability === 'listing' ? ('listing' as const) : (asker ?? { deviceIdHash: session.deviceIdHash, userAgent: session.userAgent, ip: session.ip });
    const resolved = await this.methods.resolve(session.userId, this.contextOf(session), { approve });
    if (!resolved.methods.some((m) => m.type === method)) {
      throw new ApiException(400, 'mfa_method_unavailable', 'This verification method is not available');
    }
  }

  /** Whether the organization, the feature switch and the person allow this method here. */
  private async mayUse(session: MfaSessionEntity, method: MfaMethodType): Promise<boolean> {
    if (!(await this.settings.featureState(`mfa.${method}`)).enabled) return false;
    const resolved = await this.methods.resolve(session.userId, this.contextOf(session), { approve: 'listing' });
    return resolved.methods.some((m) => m.type === method);
  }

  async challenge(mfaToken: string, method: MfaMethodType) {
    const session = await this.findSession(mfaToken);
    if (!session || session.attempts >= MFA_SESSION_LOCKED_ATTEMPTS) throw invalidSession();
    if (method !== 'sms' && method !== 'email') {
      throw new ApiException(400, 'mfa_method_unavailable', method === 'approve' ? 'Start the request on your other device instead' : 'No code is sent for this method: enter it directly');
    }
    await this.requireMethod(session, method);
    const user = await this.dataSource.getRepository(UserEntity).findOneByOrFail({ id: session.userId });
    const sent = await this.otp.send({
      userId: user.id,
      firstName: user.firstName,
      purpose: session.kind === 'login' ? 'login' : 'step_up',
      context: this.contextOf(session),
      channel: method,
      destination: method === 'sms' ? user.phone! : user.email,
      sessionId: session.id,
    });
    await this.audit.record({
      action: 'auth:mfa-challenge',
      outcome: 'success',
      actorId: user.id,
      resourceType: 'users',
      resourceId: user.id,
      details: { method, kind: session.kind },
    });
    return {
      method,
      target: method === 'sms' ? maskPhone(user.phone!) : maskEmail(user.email),
      resendAfterSeconds: sent.resendAfterSeconds,
      expiresInSeconds: sent.expiresInSeconds,
    };
  }

  /**
   * Checks one code. Every try counts against the session and (for SMS/email) the challenge, and a
   * wrong one also counts toward the account lockout. The session completes at most once.
   */
  async verifyFactor(mfaToken: string, method: MfaMethodType, code: string, kind: 'login' | 'step_up', actorId?: string, askerSessionId?: string | null) {
    const byAuthenticator = (type: 'totp' | 'inapp', session: MfaSessionEntity): Promise<boolean> | false => {
      if (type === 'totp') return /^\d{6}$/.test(code) && this.mfa.verifyTotp(session.userId, code);
      // A step-up must know which session asks, or the code of that very session could pass it.
      if (kind === 'step_up' && !askerSessionId) return false;
      return this.inapp.verifyCode(session.userId, { kind, sessionId: askerSessionId ?? null, deviceIdHash: session.deviceIdHash }, code);
    };
    return this.runFactor(mfaToken, method, kind, actorId, async (session, user) => {
      if (method === 'sms' || method === 'email') {
        const result = await this.otp.verify({
          userId: user.id,
          purpose: kind === 'login' ? 'login' : 'step_up',
          channel: method,
          sessionId: session.id,
          code,
        });
        return { ok: result.ok, expired: !result.ok && result.reason === 'expired' };
      }
      if (method === 'totp' || method === 'inapp') {
        if (await byAuthenticator(method, session)) return { ok: true };
        // People do not tell the two authenticators apart: a code of the other one is as good, when that one may be used here.
        // It is still one try, with the same limits, and the audit trail names the one that was really used.
        const other = method === 'totp' ? 'inapp' : 'totp';
        return (await this.mayUse(session, other)) && (await byAuthenticator(other, session)) ? { ok: true, used: other } : { ok: false };
      }
      if (method === 'approve') return { ok: await this.approvals.verifyCode(session.id, code) };
      return { ok: await this.mfa.verifyRecoveryCode(user.id, code) };
    });
  }

  /** The options a passkey needs to answer this half-finished sign-in (or step-up). */
  async passkeyOptions(mfaToken: string, kind: 'login' | 'step_up', actorId?: string) {
    const session = await this.findSession(mfaToken, kind);
    if (!session || session.attempts >= MFA_SESSION_LOCKED_ATTEMPTS || (actorId !== undefined && session.userId !== actorId)) throw invalidSession();
    const user = await this.dataSource.getRepository(UserEntity).findOneBy({ id: session.userId });
    if (!user || user.status !== 'active' || (user.lockedUntil && user.lockedUntil > new Date())) throw invalidSession();
    await this.requireMethod(session, 'passkey');
    return this.passkeys.sessionOptions(session, kind === 'login' ? 'mfa' : 'step_up');
  }

  /**
   * Finishes the sign-in (or step-up) with the passkey the person just used. It must be one of theirs and the device must
   * have checked it was them. Every try counts against the session, and a wrong one counts toward the account lockout.
   */
  async verifyPasskey(mfaToken: string, response: AuthenticationResponseJSON, kind: 'login' | 'step_up', actorId?: string) {
    return this.runFactor(mfaToken, 'passkey', kind, actorId, async (session) => {
      const check = await this.passkeys.checkSession(session, kind === 'login' ? 'mfa' : 'step_up', response);
      if (check.ok) return { ok: true };
      return { ok: false, detail: check.reason, error: check.error, skipLockout: check.reason === 'expired' };
    });
  }

  private async runFactor(
    mfaToken: string,
    method: MfaMethodType,
    kind: 'login' | 'step_up',
    actorId: string | undefined,
    evaluate: (session: MfaSessionEntity, user: UserEntity) => Promise<{ ok: boolean; used?: MfaMethodType; expired?: boolean; detail?: string; error?: ApiException; skipLockout?: boolean }>,
  ) {
    const session = await this.findSession(mfaToken, kind);
    if (!session || (actorId !== undefined && session.userId !== actorId)) throw invalidSession();
    const user = await this.dataSource.getRepository(UserEntity).findOneBy({ id: session.userId });
    const action = kind === 'login' ? 'auth:login' : 'auth:step-up';
    const deny = async (reason: string, error: ApiException, detail?: string): Promise<never> => {
      await this.audit.record({
        action,
        outcome: 'denied',
        actorId: session.userId,
        resourceType: 'users',
        resourceId: session.userId,
        details: { reason, method, ...(detail ? { detail } : {}) },
      });
      throw error;
    };
    if (!user || user.status !== 'active' || (user.lockedUntil && user.lockedUntil > new Date())) {
      return deny('locked', invalidSession());
    }

    const counted = await this.sessions
      .createQueryBuilder()
      .update()
      .set({ attempts: () => 'attempts + 1' })
      .where('id = :id AND completed_at IS NULL AND attempts < :max', { id: session.id, max: MFA_SESSION_MAX_ATTEMPTS })
      .updateEntity(false)
      .execute();
    if (counted.affected !== 1) return deny('mfa-attempts-exhausted', invalidSession());

    await this.requireMethod(session, method, 'listing');

    if (!(await this.lockout.reserve(user.id))) return deny('locked', invalidSession());
    let outcome: Awaited<ReturnType<typeof evaluate>>;
    try {
      outcome = await evaluate(session, user);
    } catch (error) {
      await this.lockout.giveBack(user.id);
      throw error;
    }
    if (outcome.ok || outcome.skipLockout) await this.lockout.giveBack(user.id);
    else await this.lockout.settle(user.id);
    if (!outcome.ok) {
      return deny('mfa-invalid', outcome.error ?? invalidCode(outcome.expired ? 'otp_expired' : 'mfa_invalid'), outcome.detail);
    }

    const completed = await this.sessions
      .createQueryBuilder()
      .update()
      .set({ completedAt: new Date() })
      .where('id = :id AND completed_at IS NULL', { id: session.id })
      .updateEntity(false)
      .execute();
    if (completed.affected !== 1) return deny('mfa-session-reused', invalidSession());
    return { session, user, method: outcome.used ?? method };
  }

  // ---- "Approve on another device" -----------------------------------------------------------------------------

  private async approvalSession(mfaToken: string, kind: 'login' | 'step_up', actorId?: string): Promise<MfaSessionEntity> {
    const session = await this.findSession(mfaToken, kind);
    if (!session || (actorId !== undefined && session.userId !== actorId)) throw invalidSession();
    return session;
  }

  /**
   * Creates the approval request for this half-finished sign-in (or step-up) and returns the number to show.
   * For a step-up, `requester` is the session that is asking; for a login it is read from the MFA session.
   */
  async startApproval(mfaToken: string, kind: 'login' | 'step_up', requester?: ApprovalRequester, actorId?: string) {
    const session = await this.approvalSession(mfaToken, kind, actorId);
    const user = await this.dataSource.getRepository(UserEntity).findOneBy({ id: session.userId });
    if (!user || user.status !== 'active' || (user.lockedUntil && user.lockedUntil > new Date())) throw invalidSession();
    // The asking session is checked as it is (a single sign-on app has no device id but is known by its session).
    await this.requireMethod(session, 'approve', 'check', requester);
    return this.approvals.start(session, requester ?? { deviceIdHash: session.deviceIdHash, userAgent: session.userAgent, ip: session.ip });
  }

  /** What the waiting screen shows. A request that was not started answers 409 `approval_missing`. */
  async pollApproval(mfaToken: string, kind: 'login' | 'step_up', actorId?: string): Promise<ApprovalPoll> {
    const session = await this.approvalSession(mfaToken, kind, actorId);
    const poll = await this.approvals.poll(session.id);
    if (!poll) throw new ApiException(409, 'approval_missing', 'No request was sent to your other device yet');
    return poll;
  }

  /** Spends an approved request and completes the MFA session, like a correct code does. Null while it is not approved. */
  async completeApproval(mfaToken: string, kind: 'login' | 'step_up', actorId?: string) {
    const session = await this.approvalSession(mfaToken, kind, actorId);
    const user = await this.dataSource.getRepository(UserEntity).findOneBy({ id: session.userId });
    const action = kind === 'login' ? 'auth:login' : 'auth:step-up';
    const deny = async (reason: string): Promise<never> => {
      await this.audit.record({ action, outcome: 'denied', actorId: session.userId, resourceType: 'users', resourceId: session.userId, details: { reason, method: 'approve' } });
      throw invalidSession();
    };
    if (!user || user.status !== 'active' || (user.lockedUntil && user.lockedUntil > new Date())) return deny('locked');
    await this.requireMethod(session, 'approve', 'listing');
    if (!(await this.approvals.consumeApproved(session.id))) return deny('approval-missing');
    const completed = await this.sessions
      .createQueryBuilder()
      .update()
      .set({ completedAt: new Date() })
      .where('id = :id AND completed_at IS NULL', { id: session.id })
      .updateEntity(false)
      .execute();
    if (completed.affected !== 1) return deny('mfa-session-reused');
    return { session, user };
  }
}
