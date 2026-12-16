import { createHmac, randomInt } from 'node:crypto';
import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import { In, IsNull, LessThan, MoreThan, type DataSource } from 'typeorm';
import { AuditService } from '../audit/audit.service.js';
import { hmacHex, safeEqual } from '../common/crypto/secrets.js';
import { ApiException } from '../common/http/api-exception.js';
import { isLocalNetworkIp } from '../common/ip.js';
import { currentRequest } from '../common/request-context.js';
import { parseUserAgent } from '../common/user-agent.js';
import type { Env } from '../config/env.js';
import { newId } from '../database/columns.js';
import type { AuthUser } from './auth-user.js';
import { SsoClientEntity } from '../sso/entities/sso.entities.js';
import { LoginApprovalEntity, type ApprovalStatus } from './entities/login-approval.entity.js';
import { MfaSessionEntity } from './entities/user-security.entities.js';
import { UserSessionEntity } from './entities/user-session.entity.js';
import { DevicesService } from './devices.service.js';
import { GeoLocator, type GeoRequest } from './sessions/geo-locator.js';
import { parseStepUpAction, stepUpActionLabel, type StepUpAction } from './step-up-actions.js';
import { cleanSummary } from './step-up-summary.js';
import { locationOf } from './sessions/session-view.js';

export const APPROVAL_TTL_SECONDS = 120;
export const APPROVAL_POLL_AFTER_SECONDS = 2;
/** A session can answer a request only when it was seen this recently. */
export const APPROVER_SEEN_WITHIN_MS = 5 * 60_000;
export const APPROVAL_LIMITS = { perUser: 6, perIp: 30, windowMs: 10 * 60_000 };
/** What the approving sessions are told to look at again after this long (the pending list is cached for at most this). */
const PENDING_CACHE_MS = 2_000;
const MAX_CACHED_USERS = 5_000;
const PURGE_INTERVAL_MS = 3_600_000;
const PURGE_AFTER_MS = 2 * 86_400_000;
const MAX_CANDIDATE_SESSIONS = 20;
/** Written to `mfa_sessions.attempts` when a device is blocked: no method can finish that sign-in any more. */
export const MFA_SESSION_LOCKED_ATTEMPTS = 1000;

/** Who is asking: the device of the sign-in (or, for a step-up, the session that wants to continue). */
export interface ApprovalRequester {
  deviceIdHash: string | null;
  userAgent: string | null;
  ip: string | null;
  /** Step-up only. */
  sessionId?: string | null;
  /** Step-up only: what the asking session is about to do. Null when it is not a known action. */
  action?: StepUpAction | null;
  /** Step-up only: a sentence about the request, written by the server (see step-up-summary.ts). */
  summary?: string | null;
  /** Step-up only: the asking session belongs to a single sign-on app. It is told apart by its session id, since an app has no device id. */
  appSession?: boolean;
}

export interface ApprovalPoll {
  status: ApprovalStatus;
  /** Only while pending: the number the signing-in screen shows. */
  number?: number;
  expiresInSeconds?: number;
}

export interface PendingApproval {
  id: string;
  kind: 'login' | 'step_up';
  /** Step-up only: what the asking device wants to do, as a key. Null for a sign-in or an unknown action. */
  action: StepUpAction | null;
  /** Step-up only: the action in plain words ("A sensitive change" when it is not known). Null for a sign-in. */
  actionLabel: string | null;
  /** Step-up only: what exactly is asked, when the asking side could say ('Send ₱1,500.00 to Maria Santos'). Null otherwise. */
  summary: string | null;
  /** Step-up only: the single sign-on app that asks, named as registered. The summary is only ever shown with it. */
  app: { name: string } | null;
  createdAt: string;
  expiresAt: string;
  device: { browser: string; os: string; type: string; label: string };
  ip: string | null;
  location: { label: string } | null;
  /** The real number and two others, in a fixed order: the person must pick the one the new device shows. */
  choices: number[];
  /** Typed on the sign-in screen when the two devices cannot reach each other in time. */
  code: string;
}

export type ApprovalDecision = 'approve' | 'deny' | 'block';

const DECIDED: Record<ApprovalDecision, ApprovalStatus> = { approve: 'approved', deny: 'denied', block: 'blocked' };

const sessionClosed = () => new ApiException(409, 'approval_closed', 'This request was already answered or has run out');

/**
 * "Approve on another device". The sign-in side creates a request and waits; a session of the same user that was
 * itself verified with a second factor (or opened on a trusted device) shows it and answers. The 6-digit code is
 * derived from OTP_PEPPER and the request id, so the table never holds it, only its keyed hash.
 */
@Injectable()
export class ApprovalsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ApprovalsService.name);
  private readonly pepper: string;
  private readonly pending = new Map<string, { at: number; rows: LoginApprovalEntity[] }>();
  private timer?: NodeJS.Timeout;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly audit: AuditService,
    private readonly devices: DevicesService,
    private readonly geo: GeoLocator,
    config: ConfigService<Env, true>,
  ) {
    this.pepper = config.get('OTP_PEPPER', { infer: true });
  }

  onModuleInit(): void {
    this.timer = setInterval(() => void this.purge().catch((error: unknown) => this.logger.error('Could not purge approvals', error instanceof Error ? error.stack : String(error))), PURGE_INTERVAL_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  private get approvals() {
    return this.dataSource.getRepository(LoginApprovalEntity);
  }

  private get userSessions() {
    return this.dataSource.getRepository(UserSessionEntity);
  }

  async purge(now = new Date()): Promise<number> {
    const result = await this.approvals.delete({ expiresAt: LessThan(new Date(now.getTime() - PURGE_AFTER_MS)) });
    return result.affected ?? 0;
  }

  // ---- code and choices --------------------------------------------------------------------------------------

  private derive(label: string, id: string): Buffer {
    return createHmac('sha256', this.pepper).update(`${label}\0${id}`).digest();
  }

  /** The 6-digit code of a request. Only the approving session is ever shown it. */
  codeFor(id: string): string {
    return String(this.derive('approval-code', id).readUInt32BE(0) % 1_000_000).padStart(6, '0');
  }

  private codeHash(id: string, userId: string, code: string): string {
    return hmacHex(this.pepper, 'approval-code-hash', id, userId, code);
  }

  choicesFor(row: Pick<LoginApprovalEntity, 'id' | 'matchNumber'>): number[] {
    const bytes = this.derive('approval-choices', row.id);
    const choices: number[] = [];
    for (let i = 1; choices.length < 2 && i < bytes.length; i++) {
      const candidate = 10 + (bytes[i]! % 90);
      if (candidate !== row.matchNumber && !choices.includes(candidate)) choices.push(candidate);
    }
    for (let candidate = 10; choices.length < 2; candidate++) {
      if (candidate !== row.matchNumber && !choices.includes(candidate)) choices.push(candidate);
    }
    choices.splice(bytes[0]! % 3, 0, row.matchNumber);
    return choices;
  }

  // ---- who may answer -----------------------------------------------------------------------------------------

  /** The session behind an access token, as the requester of a step-up. Null when the token has no session. */
  async requesterOf(user: AuthUser): Promise<ApprovalRequester | null> {
    if (!user.sessionId) return null;
    const row = await this.userSessions.findOneBy({ id: user.sessionId, userId: user.id, endedAt: IsNull() });
    if (!row) return null;
    return { deviceIdHash: row.deviceIdHash, userAgent: row.userAgent, ip: currentRequest()?.ip ?? row.ipLast, sessionId: row.id, appSession: row.clientId !== null };
  }

  private qualifies(row: UserSessionEntity, trusted: ReadonlySet<string>): boolean {
    return row.clientId === null && (row.mfaMethod !== null || (row.deviceIdHash !== null && trusted.has(row.deviceIdHash)));
  }

  private differsFrom(row: Pick<UserSessionEntity, 'id' | 'deviceIdHash'>, requester: Pick<ApprovalRequester, 'deviceIdHash' | 'sessionId'>): boolean {
    return row.id !== requester.sessionId && (requester.deviceIdHash === null || row.deviceIdHash !== requester.deviceIdHash);
  }

  /** The user's open dashboard sessions seen recently, newest first (at most MAX_CANDIDATE_SESSIONS). */
  private openSessions(userId: string, now: Date): Promise<UserSessionEntity[]> {
    return this.userSessions.find({
      where: { userId, endedAt: IsNull(), clientId: IsNull(), lastSeenAt: MoreThan(new Date(now.getTime() - APPROVER_SEEN_WITHIN_MS)), expiresAt: MoreThan(now) },
      order: { lastSeenAt: 'DESC' },
      take: MAX_CANDIDATE_SESSIONS,
    });
  }

  /** The open sessions that may answer "approve on another device": the same ones may show the in-app authenticator code. */
  async answeringSessions(userId: string, now = new Date()): Promise<UserSessionEntity[]> {
    const rows = await this.openSessions(userId, now);
    const trusted = rows.some((row) => row.mfaMethod === null) ? await this.devices.trustedHashes(userId, now) : new Set<string>();
    return rows.filter((row) => this.qualifies(row, trusted));
  }

  /** Whether this very session (already loaded, open) may answer, and so may show the in-app code. */
  async mayAnswer(row: UserSessionEntity, now = new Date()): Promise<boolean> {
    if (row.endedAt !== null || row.expiresAt <= now) return false;
    return this.qualifies(row, row.mfaMethod === null ? await this.devices.trustedHashes(row.userId, now) : new Set<string>());
  }

  /**
   * Whether another open session could answer. The signing-in device must send its device id: without it there is no
   * way to tell its own sessions apart (or to block it), so the method is not offered.
   */
  async isAvailable(userId: string, requester: Pick<ApprovalRequester, 'deviceIdHash' | 'sessionId' | 'appSession'>, now = new Date()): Promise<boolean> {
    // A single sign-on app has no device id, but its session is known by id, and only dashboard sessions (clientId null) can answer.
    if (!requester.deviceIdHash && !(requester.appSession && requester.sessionId)) return false;
    const rows = await this.openSessions(userId, now);
    const others = rows.filter((row) => this.differsFrom(row, requester));
    if (others.length === 0) return false;
    if (others.some((row) => row.mfaMethod !== null)) return true;
    const trusted = await this.devices.trustedHashes(userId, now);
    return others.some((row) => this.qualifies(row, trusted));
  }

  /** The session that answers must still be open now (not just in a cache), come from this app, and not be the asker's device. */
  private async approverSession(user: AuthUser, request: LoginApprovalEntity, now: Date): Promise<UserSessionEntity> {
    const notAllowed = () => new ApiException(403, 'approval_not_allowed', 'This device cannot answer sign-in requests. Use a device where you signed in with a verification code.');
    if (!user.sessionId || user.clientId) throw notAllowed();
    const row = await this.userSessions.findOneBy({ id: user.sessionId, userId: user.id, endedAt: IsNull() });
    if (!row || row.expiresAt <= now) throw new ApiException(401, 'session_terminated', 'This sign-in has ended. Sign in again.');
    const trusted = await this.devices.trustedHashes(user.id, now);
    if (!this.qualifies(row, trusted) || !this.differsFrom(row, request)) throw notAllowed();
    if (request.requesterSessionId === row.id) throw notAllowed();
    return row;
  }

  // ---- sign-in side --------------------------------------------------------------------------------------------

  async latestFor(mfaSessionId: string): Promise<LoginApprovalEntity | null> {
    return this.approvals.findOne({ where: { mfaSessionId }, order: { createdAt: 'DESC' } });
  }

  /** Creates the request of an MFA session; a still pending one of the same session is replaced. */
  async start(mfaSession: MfaSessionEntity, requester: ApprovalRequester, now = new Date()): Promise<{ number: number; expiresInSeconds: number; pollAfterSeconds: number }> {
    const latest = await this.latestFor(mfaSession.id);
    if (latest && (latest.status === 'denied' || latest.status === 'blocked')) {
      throw new ApiException(409, 'approval_refused', 'This sign-in was refused from your other device. Use another way to verify.');
    }
    await this.enforceLimits(mfaSession.userId, requester.ip, now);
    await this.approvals
      .createQueryBuilder()
      .update()
      .set({ status: 'expired' })
      .where('mfa_session_id = :id AND status = :pending', { id: mfaSession.id, pending: 'pending' })
      .updateEntity(false)
      .execute();

    const id = newId();
    const number = randomInt(10, 100);
    const location = await this.locate(requester.ip);
    await this.approvals.insert({
      id,
      userId: mfaSession.userId,
      mfaSessionId: mfaSession.id,
      kind: mfaSession.kind,
      action: mfaSession.kind === 'step_up' ? parseStepUpAction(requester.action) : null,
      summary: mfaSession.kind === 'step_up' && requester.appSession ? cleanSummary(requester.summary) : null,
      status: 'pending',
      matchNumber: number,
      codeHash: this.codeHash(id, mfaSession.userId, this.codeFor(id)),
      deviceIdHash: requester.deviceIdHash,
      userAgent: requester.userAgent?.slice(0, 255) ?? null,
      ip: requester.ip,
      country: location?.country ?? null,
      region: location?.region ?? null,
      city: location?.city ?? null,
      requesterSessionId: mfaSession.kind === 'step_up' ? (requester.sessionId ?? null) : null,
      decidedBySessionId: null,
      decidedAt: null,
      createdAt: now,
      expiresAt: new Date(now.getTime() + APPROVAL_TTL_SECONDS * 1000),
      consumedAt: null,
    });
    this.pending.delete(mfaSession.userId);
    await this.audit.record({
      action: 'auth:approval-request',
      outcome: 'success',
      actorId: mfaSession.userId,
      resourceType: 'users',
      resourceId: mfaSession.userId,
      details: { approvalId: id, kind: mfaSession.kind, ...this.actionDetails(mfaSession.kind, parseStepUpAction(requester.action)), device: parseUserAgent(requester.userAgent).label, ip: requester.ip },
    });
    return { number, expiresInSeconds: APPROVAL_TTL_SECONDS, pollAfterSeconds: APPROVAL_POLL_AFTER_SECONDS };
  }

  private async enforceLimits(userId: string, ip: string | null, now: Date): Promise<void> {
    const since = new Date(now.getTime() - APPROVAL_LIMITS.windowMs);
    const byUser = await this.approvals.createQueryBuilder('a').where('a.userId = :userId AND a.createdAt >= :since', { userId, since }).getCount();
    const byIp = ip ? await this.approvals.createQueryBuilder('a').where('a.ip = :ip AND a.createdAt >= :since', { ip, since }).getCount() : 0;
    if (byUser >= APPROVAL_LIMITS.perUser || byIp >= APPROVAL_LIMITS.perIp) {
      throw new ApiException(429, 'rate_limited', 'Too many requests to your other devices. Use another way to verify, or try again in a few minutes.', { headers: { 'Retry-After': '300' } });
    }
  }

  private async locate(ip: string | null): Promise<{ country: string | null; region: string | null; city: string | null } | null> {
    if (!ip || isLocalNetworkIp(ip)) return null;
    const request = currentRequest();
    const geoRequest: GeoRequest | undefined = request && request.ip === ip ? { geo: request.geo, signed: request.signed } : undefined;
    try {
      return await this.geo.locate(ip, geoRequest);
    } catch (error) {
      this.logger.warn(`Could not look up a location: ${error instanceof Error ? error.message : String(error)}`);
      return null;
    }
  }

  /** What the signing-in screen sees. A request that ran out is marked as expired on the way. */
  async poll(mfaSessionId: string, now = new Date()): Promise<ApprovalPoll | null> {
    const row = await this.latestFor(mfaSessionId);
    if (!row) return null;
    if (row.status === 'pending') {
      if (row.expiresAt > now) return { status: 'pending', number: row.matchNumber, expiresInSeconds: Math.max(1, Math.ceil((row.expiresAt.getTime() - now.getTime()) / 1000)) };
      await this.expire(row);
      return { status: 'expired' };
    }
    if (row.status === 'approved' && row.consumedAt) return { status: 'expired' };
    return { status: row.status };
  }

  private async expire(row: LoginApprovalEntity): Promise<void> {
    const result = await this.approvals
      .createQueryBuilder()
      .update()
      .set({ status: 'expired' })
      .where('id = :id AND status = :pending', { id: row.id, pending: 'pending' })
      .updateEntity(false)
      .execute();
    this.pending.delete(row.userId);
    if (result.affected === 1) await this.record('auth:approval-expire', row, { kind: row.kind, ...this.actionDetails(row.kind, parseStepUpAction(row.action)) });
  }

  /** Uses an approved request to finish the sign-in. True for exactly one caller. */
  async consumeApproved(mfaSessionId: string): Promise<LoginApprovalEntity | null> {
    const row = await this.approvals.findOne({ where: { mfaSessionId, status: 'approved', consumedAt: IsNull() }, order: { createdAt: 'DESC' } });
    if (!row) return null;
    const result = await this.approvals
      .createQueryBuilder()
      .update()
      .set({ consumedAt: new Date() })
      .where('id = :id AND status = :approved AND consumed_at IS NULL', { id: row.id, approved: 'approved' })
      .updateEntity(false)
      .execute();
    return result.affected === 1 ? row : null;
  }

  /** The 6-digit code typed on the signing-in screen counts as an approval. Compared in constant time, works once. */
  async verifyCode(mfaSessionId: string, code: string, now = new Date()): Promise<boolean> {
    const row = await this.approvals.findOne({ where: { mfaSessionId, status: 'pending', expiresAt: MoreThan(now) }, order: { createdAt: 'DESC' } });
    const shaped = /^\d{6}$/.test(code);
    const candidate = row ? this.codeHash(row.id, row.userId, shaped ? code : 'x') : hmacHex(this.pepper, 'approval-dummy', code);
    const stored = row?.codeHash ?? hmacHex(this.pepper, 'approval-dummy', 'none');
    const matches = safeEqual(candidate, stored);
    if (!row || !shaped || !matches) return false;
    const result = await this.approvals
      .createQueryBuilder()
      .update()
      .set({ status: 'approved', decidedAt: now, consumedAt: now })
      .where('id = :id AND status = :pending AND expires_at > :now', { id: row.id, pending: 'pending', now })
      .updateEntity(false)
      .execute();
    if (result.affected !== 1) return false;
    this.pending.delete(row.userId);
    await this.record('auth:approval-approve', row, { kind: row.kind, ...this.actionDetails(row.kind, parseStepUpAction(row.action)), via: 'code' });
    return true;
  }

  // ---- approving side -------------------------------------------------------------------------------------------

  private async pendingRows(userId: string, now: Date): Promise<LoginApprovalEntity[]> {
    const cached = this.pending.get(userId);
    if (cached && now.getTime() - cached.at < PENDING_CACHE_MS && now.getTime() >= cached.at) return cached.rows;
    const rows = await this.approvals.find({ where: { userId, status: 'pending', expiresAt: MoreThan(now) }, order: { createdAt: 'DESC' }, take: 5 });
    if (this.pending.size >= MAX_CACHED_USERS) this.pending.delete(this.pending.keys().next().value!);
    this.pending.set(userId, { at: now.getTime(), rows });
    return rows;
  }

  /** The requests this session can answer, newest first. Nothing is read about the session while nothing is pending. */
  async pendingFor(user: AuthUser, now = new Date()): Promise<PendingApproval[]> {
    const rows = (await this.pendingRows(user.id, now)).filter((row) => row.expiresAt > now);
    if (rows.length === 0 || !user.sessionId || user.clientId) return [];
    const session = await this.userSessions.findOneBy({ id: user.sessionId, userId: user.id, endedAt: IsNull() });
    if (!session) return [];
    const trusted = await this.devices.trustedHashes(user.id, now);
    if (!this.qualifies(session, trusted)) return [];
    const answerable = rows.filter((row) => this.differsFrom(session, row) && row.requesterSessionId !== session.id);
    const apps = await this.appsAsking(answerable);
    return answerable.map((row) => this.view(row, apps.get(row.id) ?? null));
  }

  /** What the request is for, as audit details: a step-up always names it (a generic label when the action is unknown). */
  private actionDetails(kind: 'login' | 'step_up', action: StepUpAction | null): Record<string, unknown> {
    return kind === 'step_up' ? { action: action ?? 'unknown', actionLabel: stepUpActionLabel(action) } : {};
  }

  /** The app behind each step-up request that came from a single sign-on session, by the name it was registered with. */
  private async appsAsking(rows: LoginApprovalEntity[]): Promise<Map<string, string>> {
    const asking = rows.filter((row) => row.kind === 'step_up' && row.requesterSessionId);
    const result = new Map<string, string>();
    if (asking.length === 0) return result;
    const sessions = await this.userSessions.find({ where: { id: In(asking.map((row) => row.requesterSessionId!)) } });
    const clientIds = [...new Set(sessions.map((s) => s.clientId).filter((id): id is string => !!id))];
    if (clientIds.length === 0) return result;
    const clients = await this.dataSource.getRepository(SsoClientEntity).find({ where: { clientId: In(clientIds) } });
    for (const row of asking) {
      const clientId = sessions.find((s) => s.id === row.requesterSessionId)?.clientId;
      if (clientId) result.set(row.id, clients.find((c) => c.clientId === clientId)?.name ?? 'An app');
    }
    return result;
  }

  private view(row: LoginApprovalEntity, app: string | null = null): PendingApproval {
    const parsed = parseUserAgent(row.userAgent);
    const location = locationOf({ ipLast: row.ip, country: row.country, region: row.region, city: row.city });
    const action = row.kind === 'step_up' ? parseStepUpAction(row.action) : null;
    return {
      id: row.id,
      kind: row.kind,
      action,
      actionLabel: row.kind === 'step_up' ? stepUpActionLabel(action) : null,
      summary: row.kind === 'step_up' && app ? row.summary : null,
      app: app ? { name: app } : null,
      createdAt: row.createdAt.toISOString(),
      expiresAt: row.expiresAt.toISOString(),
      device: { browser: parsed.browser, os: parsed.os, type: parsed.type, label: parsed.label },
      ip: row.ip,
      location: location ? { label: location.label } : null,
      choices: this.choicesFor(row),
      code: this.codeFor(row.id),
    };
  }

  /**
   * Answers a request. Only a pending request that belongs to the caller can be answered, once. Approve and block need
   * the answering session to be open right now and to qualify; a wrong number counts as a refusal.
   */
  async decide(user: AuthUser, id: string, decision: ApprovalDecision, number: number | undefined, currentDeviceHash: string | null, now = new Date()): Promise<{ status: ApprovalStatus }> {
    const row = await this.approvals.findOneBy({ id, userId: user.id });
    if (!row) throw new ApiException(404, 'not_found', 'Request not found');
    if (row.status !== 'pending') throw sessionClosed();
    if (row.expiresAt <= now) {
      await this.expire(row);
      throw sessionClosed();
    }
    let session: UserSessionEntity | null = null;
    if (decision !== 'deny') session = await this.approverSession(user, row, now);

    let outcome = decision;
    if (decision === 'approve' && number !== row.matchNumber) outcome = 'deny';
    if (decision === 'block' && !row.deviceIdHash) throw new ApiException(409, 'approval_no_device', 'This request did not say which device it came from, so it cannot be blocked.');

    const result = await this.approvals
      .createQueryBuilder()
      .update()
      .set({ status: DECIDED[outcome], decidedAt: now, decidedBySessionId: user.sessionId ?? null })
      .where('id = :id AND status = :pending AND expires_at > :now', { id: row.id, pending: 'pending', now })
      .updateEntity(false)
      .execute();
    this.pending.delete(user.id);
    if (result.affected !== 1) throw sessionClosed();

    const details = { kind: row.kind, ...this.actionDetails(row.kind, parseStepUpAction(row.action)), answeredOn: session ? parseUserAgent(session.userAgent).label : undefined, ...(outcome !== decision ? { reason: 'number-mismatch' } : {}) };
    if (outcome === 'block') {
      // The sign-in cannot go on with any method: the device is blocked, so its MFA session ends too.
      await this.endMfaSession(row.mfaSessionId);
      await this.devices.blockByHash(user.id, { deviceIdHash: row.deviceIdHash!, userAgent: row.userAgent, ip: row.ip }, currentDeviceHash, { via: 'approval' });
    }
    await this.record(`auth:approval-${outcome === 'approve' ? 'approve' : outcome === 'deny' ? 'deny' : 'block'}`, row, details, user.id);
    if (outcome !== decision) throw new ApiException(409, 'approval_number_mismatch', 'That was not the number on the new device, so the sign-in was denied. If it was you, try signing in again.');
    return { status: DECIDED[outcome] };
  }

  private async endMfaSession(mfaSessionId: string): Promise<void> {
    await this.dataSource
      .getRepository(MfaSessionEntity)
      .createQueryBuilder()
      .update()
      .set({ attempts: MFA_SESSION_LOCKED_ATTEMPTS })
      .where('id = :id AND completed_at IS NULL', { id: mfaSessionId })
      .updateEntity(false)
      .execute();
  }

  private async record(action: string, row: LoginApprovalEntity, extra: Record<string, unknown>, actorId = row.userId): Promise<void> {
    const location = locationOf({ ipLast: row.ip, country: row.country, region: row.region, city: row.city });
    await this.audit.record({
      action,
      outcome: 'success',
      actorId,
      resourceType: 'users',
      resourceId: row.userId,
      details: { approvalId: row.id, device: parseUserAgent(row.userAgent).label, ip: row.ip, ...(location ? { location: location.label } : {}), ...extra },
    });
  }
}
