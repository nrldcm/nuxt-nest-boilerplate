import { Subject } from 'rxjs';
import { AuthenticationError, type AuthenticationEvent, type AuthenticationEvents, type AuthenticationStorage, type RefreshTokenRecord, type TokenService } from '@nestjs/authentication';
import { ConfigService } from '@nestjs/config';
import { NotFoundException } from '@nestjs/common';
import { QueryFailedError, type DataSource } from 'typeorm';
import type { AuditService } from '../../audit/audit.service.js';
import { runWithRequestContext } from '../../common/request-context.js';
import { RefreshTokenEntity } from '../entities/auth-store.entities.js';
import { UserDeviceEntity } from '../entities/user-security.entities.js';
import { SsoClientEntity } from '../../sso/entities/sso.entities.js';
import { UserSessionEntity } from '../entities/user-session.entity.js';
import type { AuthUser } from '../auth-user.js';
import { GeoLocator, type GeoLocation } from './geo-locator.js';
import { SessionsService, SESSION_THROTTLE_MS } from './sessions.service.js';

const NOW = new Date('2026-03-01T10:00:00.000Z');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0 Safari/537.36';

function row(overrides: Partial<UserSessionEntity> = {}): UserSessionEntity {
  return {
    id: 'sid-1',
    userId: 'u1',
    familyId: 'fam-1',
    deviceIdHash: 'dev-1',
    userAgent: UA,
    browser: 'Chrome',
    os: 'Windows',
    deviceType: 'desktop',
    ipFirst: '8.8.8.8',
    ipLast: '8.8.8.8',
    country: null,
    region: null,
    city: null,
    authMethod: 'password',
    mfaMethod: null,
    clientId: null,
    inappUsedStep: null,
    createdAt: NOW,
    lastSeenAt: NOW,
    lastActiveAt: NOW,
    expiresAt: new Date(NOW.getTime() + 86_400_000),
    endedAt: null,
    endReason: null,
    ...overrides,
  };
}

interface Call {
  op: 'update' | 'delete';
  set?: Record<string, unknown>;
  where?: string;
  params?: Record<string, unknown>;
}

function setup(options: { deferred?: boolean; location?: GeoLocation | null; config?: Record<string, unknown> } = {}) {
  const calls: Call[] = [];
  const queued: UserSessionEntity[][] = [];
  let rawFamilies: { familyId: string }[] = [];
  const builder = () => {
    const call: Call = { op: 'update' };
    const qb = {
      update: () => qb,
      delete: () => ((call.op = 'delete'), qb),
      set: (values: Record<string, unknown>) => ((call.set = values), qb),
      where: (sql: string, params?: Record<string, unknown>) => ((call.where = sql), (call.params = params), qb),
      andWhere: () => qb,
      orderBy: () => qb,
      addOrderBy: () => qb,
      limit: () => qb,
      select: () => qb,
      updateEntity: () => qb,
      execute: async () => (calls.push(call), { affected: 1 }),
      getMany: async () => queued.shift() ?? [],
      getRawMany: async () => rawFamilies,
    };
    return qb;
  };
  const sessions = {
    insert: vi.fn(async (_row: unknown) => undefined),
    update: vi.fn(async (_where: unknown, _values: unknown) => undefined),
    findOne: vi.fn(async (_options: unknown): Promise<unknown> => null),
    findOneBy: vi.fn(async (_where: unknown): Promise<unknown> => null),
    find: vi.fn(async (_options: unknown): Promise<unknown[]> => []),
    createQueryBuilder: vi.fn(builder),
  };
  const refreshTokens = {
    findOne: vi.fn(async (_options: unknown): Promise<unknown> => null),
    createQueryBuilder: vi.fn(builder),
  };
  const devices = {
    find: vi.fn(async (_options: unknown): Promise<unknown[]> => [
      { id: 'd1', deviceIdHash: 'dev-1' },
      { id: 'd2', deviceIdHash: 'dev-2' },
    ]),
    update: vi.fn(async (_where: { id: { value: string[] } }, _values: unknown) => undefined),
  };
  const clients = { find: vi.fn(async (_options: unknown): Promise<unknown[]> => []) };
  const repositories = new Map<unknown, unknown>([[RefreshTokenEntity, refreshTokens], [UserDeviceEntity, devices], [SsoClientEntity, clients]]);
  const dataSource = { getRepository: (entity: unknown) => repositories.get(entity) ?? sessions };
  const store = {
    getRefreshToken: vi.fn(async (_id: string): Promise<RefreshTokenRecord | undefined> => undefined),
    revokeRefreshTokenFamily: vi.fn(async (_family: string) => undefined),
  };
  const tokens = { revokeAll: vi.fn(async (_id: string) => undefined) };
  const events = new Subject<AuthenticationEvent>();
  const locate = vi.fn(async (_ip: string, _request?: unknown): Promise<GeoLocation | null> => options.location ?? null);
  const geo = { deferred: options.deferred ?? false, locate } as unknown as GeoLocator;
  const audit = { record: vi.fn(async (_entry: unknown) => undefined) };
  const values: Record<string, unknown> = { SESSION_CACHE_TTL_MS: 5_000, SESSION_RETENTION_DAYS: 30, OTP_PEPPER: 'p'.repeat(40), REFRESH_TOKEN_TTL: '7d', ...options.config };
  const config = { get: (key: string) => values[key] } as unknown as ConfigService;
  const service = new SessionsService(
    dataSource as unknown as DataSource,
    tokens as unknown as TokenService,
    { refreshTokens: store } as unknown as AuthenticationStorage,
    { events$: events.asObservable() } as unknown as AuthenticationEvents,
    geo,
    audit as unknown as AuditService,
    config as never,
  );
  service.onModuleInit();
  return { service, sessions, clients, devices, refreshTokens, store, tokens, events, locate, audit, calls, queued, setFamilies: (f: { familyId: string }[]) => (rawFamilies = f) };
}

const user = (overrides: Partial<AuthUser> = {}) => ({ id: 'u1', sessionId: 'sid-1', ...overrides }) as AuthUser;
const inRequest = <T>(ip: string, fn: () => T, extra: { geo?: object; signed?: boolean } = {}) =>
  runWithRequestContext({ requestId: 'r1', ip, userAgent: UA, ...extra }, fn);
const flush = () => new Promise((resolve) => setImmediate(resolve));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});
afterEach(() => vi.useRealTimers());

describe('SessionsService.open', () => {
  const input = { id: 'sid-1', familyId: 'fam-1', userId: 'u1', deviceIdHash: 'dev-1', ip: '8.8.8.8', userAgent: UA, authMethod: 'google', mfaMethod: 'sms', expiresAt: NOW };

  it('stores the single sign-on app of the session, or null', async () => {
    const { service, sessions } = setup();
    await service.open({ ...input, clientId: 'app-1' });
    await service.open({ ...input, id: 'sid-2' });
    expect(sessions.insert).toHaveBeenNthCalledWith(1, expect.objectContaining({ clientId: 'app-1' }));
    expect(sessions.insert).toHaveBeenNthCalledWith(2, expect.objectContaining({ clientId: null }));
  });

  it('records the sign-in with the parsed browser and starts it alive', async () => {
    const { service, sessions } = setup();
    await service.open(input);
    expect(sessions.insert).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'sid-1', familyId: 'fam-1', browser: 'Chrome', os: 'Windows', deviceType: 'desktop', ipFirst: '8.8.8.8', ipLast: '8.8.8.8', authMethod: 'google', mfaMethod: 'sms', endedAt: null, country: null }),
    );
    await expect(service.isEnded('sid-1', 'u1')).resolves.toBe(false);
    expect(sessions.findOne).not.toHaveBeenCalled();
  });

  it('stores an immediate location with the row', async () => {
    const { service, sessions } = setup({ location: { country: 'PH', region: 'Metro Manila', city: 'Manila' } });
    await service.open(input);
    expect(sessions.insert).toHaveBeenCalledWith(expect.objectContaining({ country: 'PH', region: 'Metro Manila', city: 'Manila' }));
  });

  it('does not wait for a slow lookup: the row goes in empty and is filled in afterwards', async () => {
    const { service, sessions, locate } = setup({ deferred: true, location: { country: 'PH', region: null, city: 'Manila' } });
    await service.open(input);
    expect(sessions.insert).toHaveBeenCalledWith(expect.objectContaining({ country: null, city: null }));
    await flush();
    expect(locate).toHaveBeenCalledWith('8.8.8.8', undefined);
    expect(sessions.update).toHaveBeenCalledWith({ id: 'sid-1' }, { country: 'PH', region: null, city: 'Manila' });
  });

  it('never looks up a private address', async () => {
    const { service, locate } = setup();
    await service.open({ ...input, ip: '192.168.1.5' });
    await service.open({ ...input, id: 'sid-2', ip: null });
    expect(locate).not.toHaveBeenCalled();
  });

  it('survives a failing lookup, immediate or deferred', async () => {
    const immediate = setup();
    immediate.locate.mockRejectedValue(new Error('boom'));
    await expect(immediate.service.open(input)).resolves.toBeUndefined();
    expect(immediate.sessions.insert).toHaveBeenCalledWith(expect.objectContaining({ country: null }));

    const deferred = setup({ deferred: true });
    deferred.locate.mockRejectedValue(new Error('boom'));
    await expect(deferred.service.open(input)).resolves.toBeUndefined();
    await flush();
    expect(deferred.sessions.update).not.toHaveBeenCalled();
  });

  it('hands the edge headers of a signed request to the locator, and only for the same address', async () => {
    const { service, locate } = setup();
    await inRequest('8.8.8.8', () => service.open(input), { geo: { country: 'PH' }, signed: true });
    expect(locate).toHaveBeenLastCalledWith('8.8.8.8', { geo: { country: 'PH' }, signed: true });
    await inRequest('9.9.9.9', () => service.open({ ...input, id: 'sid-2' }), { geo: { country: 'PH' }, signed: true });
    expect(locate).toHaveBeenLastCalledWith('8.8.8.8', undefined);
  });
});

describe('SessionsService.isEnded', () => {
  it('asks the database once, then answers from the cache', async () => {
    const { service, sessions } = setup();
    sessions.findOne.mockResolvedValue(row());
    await expect(service.isEnded('sid-1', 'u1')).resolves.toBe(false);
    await expect(service.isEnded('sid-1', 'u1')).resolves.toBe(false);
    expect(sessions.findOne).toHaveBeenCalledTimes(1);
  });

  it('asks again once the cache entry is older than the TTL', async () => {
    const { service, sessions } = setup();
    sessions.findOne.mockResolvedValue(row());
    await service.isEnded('sid-1', 'u1');
    vi.setSystemTime(NOW.getTime() + 5_001);
    await service.isEnded('sid-1', 'u1');
    expect(sessions.findOne).toHaveBeenCalledTimes(2);
  });

  it('remembers an ended session', async () => {
    const { service, sessions } = setup();
    sessions.findOne.mockResolvedValue(row({ endedAt: NOW, endReason: 'logout' }));
    await expect(service.isEnded('sid-1', 'u1')).resolves.toBe(true);
    await expect(service.isEnded('sid-1', 'u1')).resolves.toBe(true);
    expect(sessions.findOne).toHaveBeenCalledTimes(1);
  });

  it('treats a session without a row (issued before sessions existed) as alive', async () => {
    const { service } = setup();
    await expect(service.isEnded('legacy', 'u1')).resolves.toBe(false);
  });

  it('shares one lookup between concurrent requests', async () => {
    const { service, sessions } = setup();
    sessions.findOne.mockResolvedValue(row());
    await Promise.all([service.isEnded('sid-1', 'u1'), service.isEnded('sid-1', 'u1'), service.isEnded('sid-1', 'u1')]);
    expect(sessions.findOne).toHaveBeenCalledTimes(1);
  });

  it('is scoped to the owner of the token', async () => {
    const { service, sessions } = setup();
    await service.isEnded('sid-1', 'u1');
    expect(sessions.findOne).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'sid-1', userId: 'u1' } }));
  });

  it('with a zero TTL every request asks the database', async () => {
    const { service, sessions } = setup({ config: { SESSION_CACHE_TTL_MS: 0 } });
    sessions.findOne.mockResolvedValue(row());
    await service.isEnded('sid-1', 'u1');
    await service.isEnded('sid-1', 'u1');
    expect(sessions.findOne).toHaveBeenCalledTimes(2);
  });
});

describe('SessionsService.touch', () => {
  it('writes the first sign of life and throttles the next ones to every 15 s', async () => {
    const { service, calls } = setup();
    await service.touch('sid-1');
    await service.touch('sid-1');
    vi.setSystemTime(NOW.getTime() + SESSION_THROTTLE_MS - 1);
    await service.touch('sid-1');
    expect(calls).toHaveLength(1);
    vi.setSystemTime(NOW.getTime() + SESSION_THROTTLE_MS);
    await service.touch('sid-1');
    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({ where: 'id = :id AND ended_at IS NULL', params: { id: 'sid-1' } });
  });

  it('keeps the sessions apart', async () => {
    const { service, calls } = setup();
    await service.touch('a');
    await service.touch('b');
    expect(calls).toHaveLength(2);
  });

  it('counts an active heartbeat as activity even right after a plain request', async () => {
    const { service, calls } = setup();
    await service.touch('sid-1');
    expect(calls[0]!.set).not.toHaveProperty('lastActiveAt');
    await service.touch('sid-1', { active: true });
    expect(calls).toHaveLength(2);
    expect(calls[1]!.set).toHaveProperty('lastActiveAt');
    await service.touch('sid-1', { active: true });
    expect(calls).toHaveLength(2);
  });

  it('an idle heartbeat never counts as activity', async () => {
    const { service, calls } = setup();
    await service.touch('sid-1', { active: false });
    expect(calls[0]!.set).toEqual({ lastSeenAt: NOW });
  });

  it('stores the latest IP and looks the new place up when it changed', async () => {
    const { service, calls, locate, sessions } = setup({ location: { country: 'US', region: null, city: null } });
    await inRequest('8.8.8.8', () => service.touch('sid-1'));
    expect(calls[0]!.set).toMatchObject({ ipLast: '8.8.8.8' });
    expect(locate).not.toHaveBeenCalled();
    vi.setSystemTime(NOW.getTime() + SESSION_THROTTLE_MS);
    await inRequest('9.9.9.9', () => service.touch('sid-1'));
    await flush();
    expect(locate).toHaveBeenCalledWith('9.9.9.9', { geo: undefined, signed: undefined });
    expect(sessions.update).toHaveBeenCalledWith({ id: 'sid-1' }, { country: 'US', region: null, city: null });
  });

  it('never throws when the write fails', async () => {
    const { service, sessions } = setup();
    sessions.createQueryBuilder.mockImplementationOnce(() => {
      throw new Error('db down');
    });
    await expect(service.touch('sid-1')).resolves.toBeUndefined();
  });

  it('heartbeat ignores a token that has no session id', async () => {
    const { service, calls } = setup();
    await service.heartbeat(user({ sessionId: undefined }), true);
    expect(calls).toHaveLength(0);
    await service.heartbeat(user(), true);
    expect(calls).toHaveLength(1);
  });
});

describe('ending sessions', () => {
  it('terminateOne ends the row, then the refresh family, and the cache learns at once', async () => {
    const { service, sessions, store, calls } = setup();
    sessions.findOneBy.mockResolvedValue(row());
    await service.isEnded('sid-1', 'u1');
    const ended = await service.terminateOne('u1', 'sid-1', 'revoked_by_user');
    expect(ended?.id).toBe('sid-1');
    expect(calls[0]!.set).toMatchObject({ endReason: 'revoked_by_user' });
    expect(calls[0]!.params).toEqual({ ids: ['sid-1'] });
    expect(store.revokeRefreshTokenFamily).toHaveBeenCalledWith('fam-1');
    await expect(service.isEnded('sid-1', 'u1')).resolves.toBe(true);
  });

  it('terminateOne answers null for a session that is not open or not theirs', async () => {
    const { service, sessions, store } = setup();
    await expect(service.terminateOne('u1', 'nope', 'logout')).resolves.toBeNull();
    expect(sessions.findOneBy).toHaveBeenCalledWith(expect.objectContaining({ id: 'nope', userId: 'u1' }));
    expect(store.revokeRefreshTokenFamily).not.toHaveBeenCalled();
  });

  it('terminateOthers ends the rows it was given', async () => {
    const { service, queued, store } = setup();
    queued.push([row({ id: 'a', familyId: 'fa' }), row({ id: 'b', familyId: 'fb' })]);
    const rows = await service.terminateOthers('u1', 'sid-1', 'revoked_by_user');
    expect(rows.map((r) => r.id)).toEqual(['a', 'b']);
    expect(store.revokeRefreshTokenFamily.mock.calls.map((c) => c[0])).toEqual(['fa', 'fb']);
  });

  it('revokeAll ends every row before the refresh tokens and marks the cache', async () => {
    const { service, sessions, tokens, calls } = setup();
    sessions.findOne.mockResolvedValue(row());
    await service.isEnded('sid-1', 'u1');
    sessions.find.mockResolvedValue([{ id: 'sid-1' }, { id: 'sid-2' }]);
    const order: string[] = [];
    tokens.revokeAll.mockImplementation(async () => void order.push(`tokens after ${calls.length} row update`));
    await service.revokeAll('u1', 'password_changed');
    expect(sessions.find).toHaveBeenCalledWith(expect.objectContaining({ select: { id: true } }));
    expect(calls[0]).toMatchObject({ set: { endReason: 'password_changed' }, params: { ids: ['sid-1', 'sid-2'] } });
    expect(order).toEqual(['tokens after 1 row update']);
    await expect(service.isEnded('sid-1', 'u1')).resolves.toBe(true);
  });

  it('ends the session of a reused refresh token', async () => {
    const { sessions, events, store } = setup();
    sessions.findOneBy.mockResolvedValue(row());
    events.next({ type: 'refresh-token-reused', userId: 'u1', tokenFamilyId: 'fam-1' });
    await flush();
    expect(sessions.findOneBy).toHaveBeenCalledWith(expect.objectContaining({ familyId: 'fam-1' }));
    expect(store.revokeRefreshTokenFamily).toHaveBeenCalledWith('fam-1');
    events.next({ type: 'sign-out', userId: 'u1', tokenFamilyId: 'fam-1' });
    await flush();
    expect(sessions.findOneBy).toHaveBeenCalledTimes(1);
  });

  it('stops listening when the module is destroyed', async () => {
    const { service, sessions, events } = setup();
    service.onModuleDestroy();
    events.next({ type: 'refresh-token-reused', userId: 'u1', tokenFamilyId: 'fam-1' });
    await flush();
    expect(sessions.findOneBy).not.toHaveBeenCalled();
  });
});

describe('own sessions', () => {
  it('revokeOwn ends another session as revoked_by_user and audits it', async () => {
    const { service, sessions, calls, audit } = setup();
    sessions.findOneBy.mockResolvedValue(row({ id: 'other' }));
    await service.revokeOwn(user(), 'other');
    expect(calls[0]!.set).toMatchObject({ endReason: 'revoked_by_user' });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'auth:session-revoke', actorId: 'u1', resourceId: 'u1', details: { sessionId: 'other', device: 'Chrome on Windows', current: false } }),
    );
  });

  it('ending the current session is a logout', async () => {
    const { service, sessions, calls, audit } = setup();
    sessions.findOneBy.mockResolvedValue(row());
    await service.revokeOwn(user(), 'sid-1');
    expect(calls[0]!.set).toMatchObject({ endReason: 'logout' });
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ details: expect.objectContaining({ current: true }) }));
  });

  it('answers 404 without auditing when there is no such open session', async () => {
    const { service, audit } = setup();
    await expect(service.revokeOwn(user(), 'nope')).rejects.toBeInstanceOf(NotFoundException);
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('ending every session also ends trust in every device', async () => {
    const { service, devices } = setup();
    await service.revokeAll('u1', 'password_changed');
    expect(devices.update).toHaveBeenCalledTimes(1);
    expect(devices.update.mock.calls[0]![0].id.value).toEqual(['d1', 'd2']);
    expect(devices.update.mock.calls[0]![1]).toEqual({ trustedUntil: null });
  });

  it('signing out everywhere else keeps trust only in the device in use', async () => {
    const { service, sessions, devices } = setup();
    sessions.findOneBy.mockResolvedValue({ id: 'sid-1', deviceIdHash: 'dev-1' });
    await service.revokeOthers(user());
    expect(devices.update.mock.calls[0]![0].id.value).toEqual(['d2']);
  });

  it('revokeOthers ends the rest and audits the count', async () => {
    const { service, queued, audit } = setup();
    queued.push([row({ id: 'a', familyId: 'fa' }), row({ id: 'b', familyId: 'fb' })]);
    await expect(service.revokeOthers(user())).resolves.toEqual({ revoked: 2 });
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'auth:sessions-revoke-others', details: { count: 2 } }));
  });

  it('revokeOthers with nothing to end stays quiet', async () => {
    const { service, audit } = setup();
    await expect(service.revokeOthers(user())).resolves.toEqual({ revoked: 0 });
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('revokeOthers needs to know which session to keep', async () => {
    const { service } = setup();
    await expect(service.revokeOthers(user({ sessionId: undefined }))).rejects.toMatchObject({ status: 409 });
  });
});

describe('refresh tokens', () => {
  const record = (overrides: Partial<RefreshTokenRecord> = {}): RefreshTokenRecord => ({
    id: 'tok',
    familyId: 'fam-1',
    userId: 'u1',
    createdAt: NOW,
    expiresAt: new Date(NOW.getTime() + 7 * 86_400_000),
    familyExpiresAt: new Date(NOW.getTime() + 30 * 86_400_000),
    claims: { sid: 'sid-1', did: 'dev-1', amr: ['sso'], mfa_via: 'totp' },
    ...overrides,
  });

  it('only looks up tokens that have the right shape', async () => {
    const { service, store } = setup();
    await expect(service.recordOf('short')).resolves.toBeUndefined();
    expect(store.getRefreshToken).not.toHaveBeenCalled();
    await service.recordOf('a'.repeat(43));
    expect(store.getRefreshToken).toHaveBeenCalledTimes(1);
    expect(store.getRefreshToken.mock.calls[0]![0]).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it('lets a live session refresh', async () => {
    const { service, sessions } = setup();
    sessions.findOneBy.mockResolvedValue(row());
    await expect(service.assertRefreshable(record())).resolves.toBeUndefined();
    expect(sessions.insert).not.toHaveBeenCalled();
  });

  it('leaves the app of a session alone on refresh, and learns it for a family from before the column existed', async () => {
    const { service, sessions, calls } = setup();
    sessions.findOneBy.mockResolvedValue(row({ clientId: 'app-1' }));
    await service.assertRefreshable(record());
    await service.refreshed(record());
    expect(calls.every((c) => !('clientId' in (c.set ?? {})))).toBe(true);
    expect(sessions.insert).not.toHaveBeenCalled();

    sessions.findOneBy.mockResolvedValue(null);
    await service.assertRefreshable(record({ claims: { sid: 'sid-9', client_id: 'app-2' } }));
    expect(sessions.insert).toHaveBeenCalledWith(expect.objectContaining({ id: 'sid-9', clientId: 'app-2' }));
  });

  it('refuses a session that has ended', async () => {
    const { service, sessions } = setup();
    sessions.findOneBy.mockResolvedValue(row({ endedAt: NOW, endReason: 'revoked_by_admin' }));
    await expect(service.assertRefreshable(record())).rejects.toBeInstanceOf(AuthenticationError);
  });

  it('gives a family from before sessions existed its row, from the claims', async () => {
    const { service, sessions } = setup();
    await inRequest('8.8.8.8', () => service.assertRefreshable(record()));
    expect(sessions.insert).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'sid-1', familyId: 'fam-1', userId: 'u1', deviceIdHash: 'dev-1', authMethod: 'sso', mfaMethod: 'totp', browser: 'Chrome', ipFirst: '8.8.8.8', endedAt: null }),
    );
  });

  it('copes with two refreshes adopting the same family at once', async () => {
    const { service, sessions } = setup();
    sessions.insert.mockRejectedValueOnce(new QueryFailedError('INSERT', [], Object.assign(new Error('duplicate key value violates unique constraint'), { code: '23505' })));
    sessions.findOneBy.mockResolvedValueOnce(null).mockResolvedValueOnce(row());
    await expect(service.assertRefreshable(record())).resolves.toBeUndefined();
  });

  it('has nothing to do for a token without a session id', async () => {
    const { service, sessions } = setup();
    await service.assertRefreshable(record({ claims: {} }));
    expect(sessions.findOneBy).not.toHaveBeenCalled();
  });

  it('moves the expiry along after a refresh, never past the family lifetime', async () => {
    const { service, calls } = setup();
    await service.refreshed(record());
    expect(calls[0]!.set!.expiresAt).toEqual(new Date(NOW.getTime() + 7 * 86_400_000));
    await service.refreshed(record({ familyExpiresAt: new Date(NOW.getTime() + 86_400_000) }));
    expect(calls[1]!.set!.expiresAt).toEqual(new Date(NOW.getTime() + 86_400_000));
  });

  it('does not fail a refresh that already succeeded when the row cannot be updated', async () => {
    const { service, sessions } = setup();
    sessions.createQueryBuilder.mockImplementationOnce(() => {
      throw new Error('db down');
    });
    await expect(service.refreshed(record())).resolves.toBeUndefined();
  });

  it('endRecord ends the session of a signed-out token, adopting it first when needed', async () => {
    const { service, sessions, calls, store } = setup();
    await service.endRecord(record(), 'logout');
    expect(sessions.insert).toHaveBeenCalled();
    expect(calls[0]!.set).toMatchObject({ endReason: 'logout' });
    expect(store.revokeRefreshTokenFamily).toHaveBeenCalledWith('fam-1');
  });

  it('endRecord leaves a session that already ended alone', async () => {
    const { service, sessions, calls } = setup();
    sessions.findOneBy.mockResolvedValue(row({ endedAt: NOW, endReason: 'logout' }));
    await service.endRecord(record(), 'logout');
    expect(calls).toHaveLength(0);
  });
});

describe('SessionsService.terminateDevice', () => {
  it('ends the recorded sessions of the device', async () => {
    const { service, sessions, store } = setup();
    sessions.find.mockResolvedValue([row(), row({ id: 'sid-2', familyId: 'fam-2' })]);
    await expect(service.terminateDevice('u1', 'dev-1', 'revoked_by_user')).resolves.toBe(2);
    expect(store.revokeRefreshTokenFamily.mock.calls.map((c) => c[0])).toEqual(['fam-1', 'fam-2']);
  });

  it('also ends a family from before sessions existed, found through the did claim', async () => {
    const { service, sessions, refreshTokens, setFamilies, calls, store } = setup();
    sessions.find.mockResolvedValue([row()]);
    setFamilies([{ familyId: 'fam-1' }, { familyId: 'legacy-fam' }]);
    refreshTokens.findOne.mockResolvedValue({
      id: 't',
      familyId: 'legacy-fam',
      userId: 'u1',
      createdAt: NOW,
      expiresAt: NOW,
      familyExpiresAt: NOW,
      usedAt: null,
      claims: { sid: 'legacy-sid', did: 'dev-1' },
    });
    await expect(service.terminateDevice('u1', 'dev-1', 'revoked_by_user')).resolves.toBe(2);
    expect(sessions.insert).toHaveBeenCalledWith(expect.objectContaining({ id: 'legacy-sid', familyId: 'legacy-fam', deviceIdHash: 'dev-1' }));
    expect(calls[0]!.params).toEqual({ ids: ['sid-1', 'legacy-sid'] });
    expect(store.revokeRefreshTokenFamily.mock.calls.map((c) => c[0])).toEqual(['fam-1', 'legacy-fam']);
  });

  it('revokes a legacy family that has no session id in its claims', async () => {
    const { service, refreshTokens, setFamilies, store } = setup();
    setFamilies([{ familyId: 'old' }]);
    refreshTokens.findOne.mockResolvedValue({ familyId: 'old', userId: 'u1', claims: { did: 'dev-1' }, expiresAt: NOW });
    await expect(service.terminateDevice('u1', 'dev-1', 'revoked_by_user')).resolves.toBe(1);
    expect(store.revokeRefreshTokenFamily).toHaveBeenCalledWith('old');
  });

  it('does nothing for a device without sessions', async () => {
    const { service, store, calls } = setup();
    await expect(service.terminateDevice('u1', 'dev-1', 'revoked_by_user')).resolves.toBe(0);
    expect(calls).toHaveLength(0);
    expect(store.revokeRefreshTokenFamily).not.toHaveBeenCalled();
  });
});

describe('SessionsService.list', () => {
  const ended = (id: string, minutes: number) => row({ id, endedAt: new Date(NOW.getTime() - minutes * 60_000), endReason: 'logout' });

  it('puts the current session first, then the others by last seen', async () => {
    const { service, sessions, calls } = setup();
    sessions.find.mockResolvedValueOnce([]).mockResolvedValueOnce([row({ id: 'a' }), row({ id: 'cur' }), row({ id: 'b' })]);
    const result = await service.list('u1', { includeEnded: false, limit: 20, currentSessionId: 'cur' });
    expect(result.items.map((i) => i.id)).toEqual(['cur', 'a', 'b']);
    expect(result.items[0]!.current).toBe(true);
    expect(result.nextCursor).toBeNull();
    expect(result.serverTime).toBe(NOW.toISOString());
    expect(calls).toHaveLength(0);
  });

  it('names the app of a single sign-on session fresh, and shows a removed one as removed', async () => {
    const { service, sessions, clients } = setup();
    clients.find.mockResolvedValueOnce([{ clientId: 'app-1', name: 'Billing', type: 'confidential' }, { clientId: 'app-2', name: 'Docs', type: 'public' }]);
    sessions.find.mockResolvedValueOnce([]).mockResolvedValueOnce([row({ id: 'a', clientId: 'app-1' }), row({ id: 'b', clientId: 'app-2' }), row({ id: 'c', clientId: 'gone' }), row({ id: 'd' })]);
    const result = await service.list('u1', { includeEnded: false, limit: 20 });
    expect(result.items.map((i) => i.app)).toEqual([
      { clientId: 'app-1', name: 'Billing', serverSide: true, removed: false },
      { clientId: 'app-2', name: 'Docs', serverSide: false, removed: false },
      { clientId: 'gone', name: 'An app that was removed', serverSide: true, removed: true },
      null,
    ]);
    expect(clients.find).toHaveBeenCalledTimes(1);
  });

  it('does not look apps up when no session belongs to one', async () => {
    const { service, sessions, clients } = setup();
    sessions.find.mockResolvedValueOnce([]).mockResolvedValueOnce([row()]);
    await service.list('u1', { includeEnded: false, limit: 20 });
    expect(clients.find).not.toHaveBeenCalled();
  });

  it('records lapsed sessions as ended when they ran out, by primary key', async () => {
    const { service, sessions, calls } = setup();
    sessions.find.mockResolvedValueOnce([{ id: 'old-1' }, { id: 'old-2' }]).mockResolvedValueOnce([]);
    await service.list('u1', { includeEnded: false, limit: 20 });
    expect(calls[0]).toMatchObject({ set: { endReason: 'expired' }, params: { ids: ['old-1', 'old-2'] } });
    expect(typeof calls[0]!.set!.endedAt).toBe('function');
  });

  it('adds ended sessions and a cursor when there are more', async () => {
    const { service, queued } = setup();
    queued.push([ended('e1', 1), ended('e2', 2), ended('e3', 3)]);
    const result = await service.list('u1', { includeEnded: true, limit: 2 });
    expect(result.items.map((i) => i.id)).toEqual(['e1', 'e2']);
    expect(result.items[0]!.status).toBe('terminated');
    expect(result.nextCursor).toEqual(expect.any(String));
  });

  it('pages through ended sessions only, from the cursor', async () => {
    const { service, sessions, queued } = setup();
    queued.push([ended('e1', 1), ended('e2', 2), ended('e3', 3)]);
    const first = await service.list('u1', { includeEnded: true, limit: 2 });
    queued.push([ended('e3', 3)]);
    const second = await service.list('u1', { includeEnded: true, limit: 2, cursor: first.nextCursor! });
    expect(second.items.map((i) => i.id)).toEqual(['e3']);
    expect(second.nextCursor).toBeNull();
    expect(sessions.find).toHaveBeenCalledTimes(3);
  });

  it('refuses a cursor made for another user', async () => {
    const { service, queued } = setup();
    queued.push([ended('e1', 1), ended('e2', 2)]);
    const first = await service.list('u1', { includeEnded: true, limit: 1 });
    await expect(service.list('u2', { includeEnded: true, limit: 1, cursor: first.nextCursor! })).rejects.toMatchObject({ status: 400 });
  });
});

describe('SessionsService.purge', () => {
  it('deletes sessions that ended or lapsed before the retention window', async () => {
    const { service, calls } = setup();
    await service.purge(NOW);
    expect(calls[0]!.op).toBe('delete');
    expect(calls[0]!.params).toEqual({ cutoff: new Date(NOW.getTime() - 30 * 86_400_000) });
  });
});
