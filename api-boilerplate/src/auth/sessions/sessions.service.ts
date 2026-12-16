import { createHash } from 'node:crypto';
import { Injectable, Logger, NotFoundException, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import { AuthenticationError, AuthenticationEvents, AuthenticationStorage, TokenService, type RefreshTokenRecord } from '@nestjs/authentication';
import type { Subscription } from 'rxjs';
import { In, IsNull, LessThanOrEqual, Not, type DataSource, type Repository } from 'typeorm';
import { change } from '../../audit/audit-changes.js';
import { AuditService } from '../../audit/audit.service.js';
import { deriveKey } from '../../common/crypto/secrets.js';
import { ApiException } from '../../common/http/api-exception.js';
import { durationMs } from '../../common/duration.js';
import { isLocalNetworkIp } from '../../common/ip.js';
import { currentRequest } from '../../common/request-context.js';
import { parseUserAgent } from '../../common/user-agent.js';
import type { Env } from '../../config/env.js';
import { DB_TYPE } from '../../database/columns.js';
import { isUniqueViolation } from '../../database/errors.js';
import { CursorCodec } from '../../notifications/cursor.js';
import type { AuthUser } from '../auth-user.js';
import { RefreshTokenEntity } from '../entities/auth-store.entities.js';
import { UserDeviceEntity } from '../entities/user-security.entities.js';
import { SsoClientEntity } from '../../sso/entities/sso.entities.js';
import { UserSessionEntity, type SessionEndReason } from '../entities/user-session.entity.js';
import { DEVICE_CLAIM, MFA_METHOD_CLAIM, SESSION_ID_CLAIM } from '../token-claims.js';
import { GeoLocator, type GeoLocation, type GeoRequest } from './geo-locator.js';
import { SessionStateCache } from './session-cache.js';
import { sessionLabel, toSessionView, type SessionApp, type SessionView } from './session-view.js';

export const SESSION_THROTTLE_MS = 15_000;
const PURGE_INTERVAL_MS = 3_600_000;
const MAX_TRACKED_SESSIONS = 50_000;
const MAX_ACTIVE_SESSIONS_LISTED = 200;
const DAY_MS = 86_400_000;
const ENDED_AT_BATCH = 500;
const REFRESH_TOKEN = /^[A-Za-z0-9_-]{43}$/;
const AMR_METHODS: Record<string, string> = { pwd: 'password', sso: 'sso', hwk: 'passkey' };

export interface OpenSessionInput {
  id: string;
  familyId: string;
  userId: string;
  deviceIdHash: string | null;
  ip: string | null;
  userAgent: string | null;
  authMethod: string;
  mfaMethod: string | null;
  /** The single sign-on app the session belongs to, if any. */
  clientId?: string | null;
  expiresAt: Date;
}

export interface SessionList {
  items: SessionView[];
  nextCursor: string | null;
  serverTime: string;
}

export interface ListSessionsOptions {
  includeEnded: boolean;
  cursor?: string | undefined;
  limit: number;
  currentSessionId?: string | undefined;
}

type FamilyRecord = Pick<RefreshTokenRecord, 'familyId' | 'userId' | 'expiresAt' | 'claims'>;

interface TouchState {
  at: number;
  activeAt: number;
  ip: string | null;
}

/** Date parameter for a keyset comparison: SQL Server's driver would round a Date to 3.33 ms and skip or repeat rows. */
const keysetDate = (date: Date): Date | string => (DB_TYPE === 'mssql' ? date.toISOString() : date);

const sessionIdOf = (record: Pick<RefreshTokenRecord, 'claims'>): string | undefined => {
  const value = record.claims?.[SESSION_ID_CLAIM];
  return typeof value === 'string' && value.length > 0 && value.length <= 36 ? value : undefined;
};

const stringClaim = (record: Pick<RefreshTokenRecord, 'claims'>, name: string): string | null => {
  const value = record.claims?.[name];
  return typeof value === 'string' && value ? value : null;
};

/**
 * Sessions are the user-facing view of refresh-token families (`user_sessions`). This service opens them at sign-in,
 * keeps their heartbeat, answers "has this session ended?" for every request through a short cache, and is the one
 * place that ends sessions, so the refresh family, the row and the cache never disagree.
 */
@Injectable()
export class SessionsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SessionsService.name);
  private readonly cache: SessionStateCache;
  private readonly cursors: CursorCodec;
  private readonly refreshTtlMs: number;
  private readonly retentionMs: number;
  private readonly touches = new Map<string, TouchState>();
  private readonly lookups = new Map<string, Promise<boolean>>();
  private subscription?: Subscription;
  private timer?: NodeJS.Timeout;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly tokens: TokenService,
    private readonly storage: AuthenticationStorage,
    private readonly events: AuthenticationEvents,
    private readonly geo: GeoLocator,
    private readonly audit: AuditService,
    config: ConfigService<Env, true>,
  ) {
    this.cache = new SessionStateCache(config.get('SESSION_CACHE_TTL_MS', { infer: true }));
    this.cursors = new CursorCodec(deriveKey(config.get('OTP_PEPPER', { infer: true }), 'sessions-cursor'));
    this.refreshTtlMs = durationMs(config.get('REFRESH_TOKEN_TTL', { infer: true }));
    this.retentionMs = config.get('SESSION_RETENTION_DAYS', { infer: true }) * DAY_MS;
  }

  private get sessions(): Repository<UserSessionEntity> {
    return this.dataSource.getRepository(UserSessionEntity);
  }

  onModuleInit(): void {
    this.subscription = this.events.events$.subscribe((event) => {
      if (event.type !== 'refresh-token-reused') return;
      this.endFamily(event.tokenFamilyId, 'refresh_reuse').catch((error: unknown) => this.logFailure('end a reused session', error));
    });
    this.timer = setInterval(() => void this.purge().catch((error: unknown) => this.logFailure('purge sessions', error)), PURGE_INTERVAL_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    this.subscription?.unsubscribe();
    if (this.timer) clearInterval(this.timer);
  }

  /** Records a sign-in. The location is looked up without delaying it: a slow or failing provider only leaves it empty. */
  async open(input: OpenSessionInput): Promise<void> {
    const now = new Date();
    const parsed = parseUserAgent(input.userAgent);
    const request = this.requestFor(input.ip);
    const location = this.geo.deferred || !input.ip || isLocalNetworkIp(input.ip) ? null : await this.locate(input.ip, request);
    await this.sessions.insert({
      id: input.id,
      userId: input.userId,
      familyId: input.familyId,
      deviceIdHash: input.deviceIdHash,
      userAgent: input.userAgent,
      browser: parsed.browser,
      os: parsed.os,
      deviceType: parsed.type,
      ipFirst: input.ip,
      ipLast: input.ip,
      country: location?.country ?? null,
      region: location?.region ?? null,
      city: location?.city ?? null,
      authMethod: input.authMethod,
      mfaMethod: input.mfaMethod,
      clientId: input.clientId ?? null,
      createdAt: now,
      lastSeenAt: now,
      lastActiveAt: now,
      expiresAt: input.expiresAt,
      endedAt: null,
      endReason: null,
    });
    this.cache.markAlive(input.id, input.userId);
    if (this.geo.deferred && input.ip) this.fillLocation(input.id, input.ip, request);
  }

  /** The refresh-token record behind a token, for callers that need its family before the library spends it. */
  async recordOf(refreshToken: string): Promise<RefreshTokenRecord | undefined> {
    if (!REFRESH_TOKEN.test(refreshToken)) return undefined;
    return this.storage.refreshTokens.getRefreshToken(createHash('sha256').update(refreshToken).digest('base64url'));
  }

  /** Refuses a refresh for a session that has ended; a family from before sessions existed gets its row on the way. */
  async assertRefreshable(record: RefreshTokenRecord): Promise<void> {
    const session = await this.adopt(record);
    if (session?.endedAt) throw new AuthenticationError('Invalid refresh token');
  }

  /** Called after a refresh succeeded: it counts as a sign of life and moves the expiry of the refresh token. */
  async refreshed(record: RefreshTokenRecord): Promise<void> {
    const sessionId = sessionIdOf(record);
    if (!sessionId) return;
    const now = new Date();
    const ip = currentRequest()?.ip ?? null;
    try {
      await this.sessions
        .createQueryBuilder()
        .update()
        .set({
          lastSeenAt: now,
          expiresAt: new Date(Math.min(now.getTime() + this.refreshTtlMs, record.familyExpiresAt.getTime())),
          ...(ip ? { ipLast: ip } : {}),
        })
        .where('id = :id AND ended_at IS NULL', { id: sessionId })
        .updateEntity(false)
        .execute();
    } catch (error) {
      this.logFailure('update a refreshed session', error);
    }
  }

  /** Whether the session behind an access token has ended. A token without a row (issued before sessions existed) has not. */
  async isEnded(sessionId: string, userId: string): Promise<boolean> {
    const cached = this.cache.isEnded(sessionId);
    if (cached !== undefined) return cached;
    const running = this.lookups.get(sessionId);
    if (running) return running;
    const lookup = this.load(sessionId, userId).finally(() => this.lookups.delete(sessionId));
    this.lookups.set(sessionId, lookup);
    return lookup;
  }

  private async load(sessionId: string, userId: string): Promise<boolean> {
    const row = await this.sessions.findOne({ select: { id: true, endedAt: true }, where: { id: sessionId, userId } });
    const ended = !!row?.endedAt;
    if (ended) this.cache.markEnded(sessionId, userId);
    else this.cache.markAlive(sessionId, userId);
    return ended;
  }

  /**
   * Records a sign of life, at most once per session every 15 s. A request counts as "seen"; a heartbeat with
   * `active` also counts as user activity. The write is a single indexed UPDATE; errors never reach the request.
   */
  async touch(sessionId: string, options: { active?: boolean } = {}): Promise<void> {
    const nowMs = Date.now();
    const ip = currentRequest()?.ip ?? null;
    const state = this.touches.get(sessionId);
    const seenDue = !state || nowMs - state.at >= SESSION_THROTTLE_MS;
    const activeDue = options.active === true && (!state || nowMs - state.activeAt >= SESSION_THROTTLE_MS);
    if (!seenDue && !activeDue) return;

    const ipChanged = !!state && !!ip && state.ip !== ip;
    this.track(sessionId, { at: nowMs, activeAt: activeDue ? nowMs : (state?.activeAt ?? 0), ip: ip ?? state?.ip ?? null });
    const now = new Date(nowMs);
    try {
      await this.sessions
        .createQueryBuilder()
        .update()
        .set({ lastSeenAt: now, ...(activeDue ? { lastActiveAt: now } : {}), ...(ip ? { ipLast: ip } : {}) })
        .where('id = :id AND ended_at IS NULL', { id: sessionId })
        .updateEntity(false)
        .execute();
    } catch (error) {
      this.logFailure('record a heartbeat', error);
      return;
    }
    if (ipChanged && ip) this.fillLocation(sessionId, ip, this.requestFor(ip));
  }

  /** `POST /auth/sessions/heartbeat`: a token without a session id (issued before sessions existed) has nothing to update. */
  async heartbeat(user: AuthUser, active: boolean): Promise<void> {
    if (user.sessionId) await this.touch(user.sessionId, { active });
  }

  async list(userId: string, options: ListSessionsOptions): Promise<SessionList> {
    const now = new Date();
    const position = options.cursor ? this.cursors.decode(userId, options.cursor) : undefined;
    await this.expireLapsed(userId, now);

    const items: SessionView[] = [];
    if (!position) {
      const active = await this.sessions.find({
        where: { userId, endedAt: IsNull() },
        order: { lastSeenAt: 'DESC', id: 'DESC' },
        take: MAX_ACTIVE_SESSIONS_LISTED,
      });
      const apps = await this.appsOf(active);
      const views = active.map((row) => toSessionView(row, now, options.currentSessionId, apps));
      items.push(...views.filter((v) => v.current), ...views.filter((v) => !v.current));
    }

    let nextCursor: string | null = null;
    if (options.includeEnded) {
      const qb = this.sessions
        .createQueryBuilder('s')
        .where('s.userId = :userId AND s.endedAt IS NOT NULL AND s.endedAt >= :since', { userId, since: new Date(now.getTime() - this.retentionMs) });
      if (position) {
        qb.andWhere('(s.endedAt < :at OR (s.endedAt = :at AND s.id < :after))', { at: keysetDate(position.createdAt), after: position.id });
      }
      const rows = await qb.orderBy('s.endedAt', 'DESC').addOrderBy('s.id', 'DESC').limit(options.limit + 1).getMany();
      const page = rows.slice(0, options.limit);
      const last = page.at(-1);
      if (rows.length > options.limit && last?.endedAt) nextCursor = this.cursors.encode(userId, { createdAt: last.endedAt, id: last.id });
      const apps = await this.appsOf(page);
      items.push(...page.map((row) => toSessionView(row, now, options.currentSessionId, apps)));
    }
    return { items, nextCursor, serverTime: now.toISOString() };
  }

  /** The apps behind single sign-on sessions, read fresh so a renamed app shows its new name and a deleted one is missing. */
  private async appsOf(rows: Pick<UserSessionEntity, 'clientId'>[]): Promise<Map<string, SessionApp>> {
    const ids = [...new Set(rows.map((row) => row.clientId).filter((id): id is string => !!id))];
    if (ids.length === 0) return new Map();
    const clients = await this.dataSource.getRepository(SsoClientEntity).find({ select: { clientId: true, name: true, type: true }, where: { clientId: In(ids) } });
    return new Map(clients.map((client) => [client.clientId, { name: client.name, serverSide: client.type === 'confidential' }]));
  }

  /** Ends one session of a user and its refresh family. Returns it, or null when it does not exist, is not theirs or already ended. */
  async terminateOne(userId: string, sessionId: string, reason: SessionEndReason): Promise<UserSessionEntity | null> {
    const row = await this.sessions.findOneBy({ id: sessionId, userId, endedAt: IsNull() });
    if (!row) return null;
    await this.endRows([row], reason);
    return row;
  }

  /** Ends every session that was issued to a single sign-on app: it was disabled, removed or lost a scope. */
  async terminateClient(clientId: string, reason: SessionEndReason): Promise<number> {
    const rows = await this.sessions.find({ where: { clientId, endedAt: IsNull() } });
    await this.endRows(rows, reason);
    return rows.length;
  }

  /** Ends every other session of a user. */
  async terminateOthers(userId: string, keepSessionId: string, reason: SessionEndReason): Promise<UserSessionEntity[]> {
    const rows = await this.sessions
      .createQueryBuilder('s')
      .where('s.userId = :userId AND s.endedAt IS NULL AND s.id <> :keep', { userId, keep: keepSessionId })
      .getMany();
    await this.endRows(rows, reason);
    return rows;
  }

  /** Ends every session of a user and revokes all their refresh tokens: sign out everywhere, password change, suspension. */
  async revokeAll(userId: string, reason: SessionEndReason): Promise<void> {
    const open = await this.sessions.find({ select: { id: true }, where: { userId, endedAt: IsNull() } });
    await this.setEnded(open.map((row) => row.id), new Date(), reason);
    this.cache.markUserEnded(userId);
    await this.tokens.revokeAll(userId);
    await this.untrustDevices(userId);
  }

  /** Whatever made the user (or an admin) end the sessions also ends "remember this device", so a code is asked again. */
  private async untrustDevices(userId: string, keepDeviceHash?: string | null): Promise<void> {
    const devices = this.dataSource.getRepository(UserDeviceEntity);
    const trusted = await devices.find({ select: { id: true, deviceIdHash: true }, where: { userId, trustedUntil: Not(IsNull()) } });
    const ids = trusted.filter((d) => !keepDeviceHash || d.deviceIdHash !== keepDeviceHash).map((d) => d.id);
    if (ids.length > 0) await devices.update({ id: In(ids) }, { trustedUntil: null });
  }

  /** Ends the session of a refresh token that was just revoked (sign-out), creating its row when it predates sessions. */
  async endRecord(record: RefreshTokenRecord, reason: SessionEndReason): Promise<void> {
    const session = await this.adopt(record);
    if (session && !session.endedAt) await this.endRows([session], reason);
  }

  /**
   * Ends every session that was opened from a device, including families that predate sessions (found through the
   * `did` claim of their refresh tokens). Returns how many sessions were ended.
   */
  async terminateDevice(userId: string, deviceIdHash: string, reason: SessionEndReason): Promise<number> {
    const rows = await this.sessions.find({ where: { userId, deviceIdHash, endedAt: IsNull() } });
    const known = new Set(rows.map((row) => row.familyId));
    const families = await this.dataSource
      .getRepository(RefreshTokenEntity)
      .createQueryBuilder('t')
      .select('DISTINCT t.familyId', 'familyId')
      .where('t.userId = :userId AND t.claims LIKE :pattern', { userId, pattern: `%"${DEVICE_CLAIM}":"${deviceIdHash}"%` })
      .getRawMany<{ familyId: string }>();

    let unrecorded = 0;
    for (const { familyId } of families.filter((f) => !known.has(f.familyId))) {
      const latest = await this.dataSource
        .getRepository(RefreshTokenEntity)
        .findOne({ where: { familyId }, order: { createdAt: 'DESC' } });
      const session = latest ? await this.adopt({ familyId, userId, expiresAt: latest.expiresAt, claims: latest.claims ?? undefined }) : null;
      if (session && !session.endedAt) rows.push(session);
      else if (!session) {
        await this.storage.refreshTokens.revokeRefreshTokenFamily(familyId);
        unrecorded += 1;
      }
    }
    await this.endRows(rows, reason);
    return rows.length + unrecorded;
  }

  async purge(now = new Date()): Promise<number> {
    const cutoff = new Date(now.getTime() - this.retentionMs);
    const result = await this.sessions
      .createQueryBuilder()
      .delete()
      .where('last_seen_at < :cutoff AND (ended_at < :cutoff OR (ended_at IS NULL AND expires_at < :cutoff))', { cutoff })
      .execute();
    return result.affected ?? 0;
  }

  /** Own sessions only: ends one, or every other one, with an audit entry. */
  async revokeOwn(user: AuthUser, sessionId: string): Promise<void> {
    const current = sessionId === user.sessionId;
    const row = await this.terminateOne(user.id, sessionId, current ? 'logout' : 'revoked_by_user');
    if (!row) throw new NotFoundException('Session not found');
    await this.audit.record({
      action: 'auth:session-revoke',
      outcome: 'success',
      actorId: user.id,
      resourceType: 'users',
      resourceId: user.id,
      details: { sessionId, device: sessionLabel(row), current },
      targetLabel: sessionLabel(row),
      changes: { session: change('Signed in', 'Signed out') },
    });
  }

  async revokeOthers(user: AuthUser): Promise<{ revoked: number }> {
    if (!user.sessionId) throw new ApiException(409, 'session_unknown', 'This sign-in has no session to keep. Sign in again.');
    const rows = await this.terminateOthers(user.id, user.sessionId, 'revoked_by_user');
    const current = await this.sessions.findOneBy({ id: user.sessionId, userId: user.id });
    await this.untrustDevices(user.id, current?.deviceIdHash);
    if (rows.length > 0) {
      await this.audit.record({
        action: 'auth:sessions-revoke-others',
        outcome: 'success',
        actorId: user.id,
        resourceType: 'users',
        resourceId: user.id,
        details: { count: rows.length },
        changes: { otherSessions: change(rows.length, 0) },
      });
    }
    return { revoked: rows.length };
  }

  /** Makes sure the family has a row. Families from before sessions existed get one from their claims. */
  private async adopt(record: FamilyRecord): Promise<UserSessionEntity | null> {
    const id = sessionIdOf(record);
    if (!id) return null;
    const existing = await this.sessions.findOneBy({ id });
    if (existing) return existing;

    const request = currentRequest();
    const userAgent = request?.userAgent ?? null;
    const parsed = parseUserAgent(userAgent);
    const now = new Date();
    const amr = record.claims?.amr;
    const firstAmr = Array.isArray(amr) && typeof amr[0] === 'string' ? amr[0] : 'pwd';
    const row: UserSessionEntity = {
      id,
      userId: record.userId,
      familyId: record.familyId,
      deviceIdHash: stringClaim(record, DEVICE_CLAIM),
      userAgent,
      browser: parsed.browser,
      os: parsed.os,
      deviceType: parsed.type,
      ipFirst: request?.ip ?? null,
      ipLast: request?.ip ?? null,
      country: null,
      region: null,
      city: null,
      authMethod: AMR_METHODS[firstAmr] ?? 'password',
      mfaMethod: stringClaim(record, MFA_METHOD_CLAIM),
      clientId: stringClaim(record, 'client_id'),
      inappUsedStep: null,
      createdAt: now,
      lastSeenAt: now,
      lastActiveAt: now,
      expiresAt: record.expiresAt,
      endedAt: null,
      endReason: null,
    };
    try {
      await this.sessions.insert(row);
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      return this.sessions.findOneBy({ id });
    }
    return row;
  }

  private async endFamily(familyId: string, reason: SessionEndReason): Promise<void> {
    const row = await this.sessions.findOneBy({ familyId, endedAt: IsNull() });
    if (row) await this.endRows([row], reason);
  }

  /** The row first, which stops the access tokens and the refresh at once, then the refresh family. */
  private async endRows(rows: UserSessionEntity[], reason: SessionEndReason): Promise<void> {
    if (rows.length === 0) return;
    await this.setEnded(rows.map((row) => row.id), new Date(), reason);
    for (const row of rows) {
      this.cache.markEnded(row.id, row.userId);
      this.touches.delete(row.id);
    }
    await Promise.all(rows.map((row) => this.storage.refreshTokens.revokeRefreshTokenFamily(row.familyId)));
  }

  /**
   * A family past its expiry is over, whether or not anyone noticed: record when it ended. The rows are found with a
   * plain read and updated by primary key: an UPDATE that scans the user's index locks it in a different order than the
   * heartbeat does, and MySQL answers such a clash with a deadlock.
   */
  private async expireLapsed(userId: string, now: Date): Promise<void> {
    const lapsed = await this.sessions.find({ select: { id: true }, where: { userId, endedAt: IsNull(), expiresAt: LessThanOrEqual(now) } });
    await this.setEnded(lapsed.map((row) => row.id), 'expiry', 'expired');
  }

  /** `'expiry'` records the moment the family ran out (`expires_at`) instead of now. */
  private async setEnded(ids: string[], endedAt: Date | 'expiry', reason: SessionEndReason): Promise<void> {
    for (let from = 0; from < ids.length; from += ENDED_AT_BATCH) {
      await this.sessions
        .createQueryBuilder()
        .update()
        .set({ endedAt: endedAt === 'expiry' ? () => 'expires_at' : endedAt, endReason: reason })
        .where('id IN (:...ids) AND ended_at IS NULL', { ids: ids.slice(from, from + ENDED_AT_BATCH) })
        .updateEntity(false)
        .execute();
    }
  }

  private requestFor(ip: string | null): GeoRequest | undefined {
    const request = currentRequest();
    return request && request.ip === ip ? { geo: request.geo, signed: request.signed } : undefined;
  }

  private async locate(ip: string, request: GeoRequest | undefined): Promise<GeoLocation | null> {
    try {
      return await this.geo.locate(ip, request);
    } catch (error) {
      this.logFailure('look up a location', error);
      return null;
    }
  }

  private fillLocation(sessionId: string, ip: string, request: GeoRequest | undefined): void {
    if (isLocalNetworkIp(ip)) return;
    void this.locate(ip, request)
      .then(async (location) => {
        if (!location) return;
        await this.sessions.update({ id: sessionId }, { country: location.country, region: location.region, city: location.city });
      })
      .catch((error: unknown) => this.logFailure('store a location', error));
  }

  private track(sessionId: string, state: TouchState): void {
    this.touches.delete(sessionId);
    if (this.touches.size >= MAX_TRACKED_SESSIONS) this.touches.delete(this.touches.keys().next().value!);
    this.touches.set(sessionId, state);
  }

  private logFailure(what: string, error: unknown): void {
    this.logger.error(`Could not ${what}`, error instanceof Error ? error.stack : String(error));
  }
}
