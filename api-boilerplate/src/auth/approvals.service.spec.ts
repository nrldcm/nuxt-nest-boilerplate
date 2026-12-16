import type { ConfigService } from '@nestjs/config';
import type { DataSource } from 'typeorm';
import type { AuditService } from '../audit/audit.service.js';
import type { ApiException } from '../common/http/api-exception.js';
import type { Env } from '../config/env.js';
import type { AuthUser } from './auth-user.js';
import { ApprovalsService, APPROVAL_LIMITS, APPROVAL_TTL_SECONDS, MFA_SESSION_LOCKED_ATTEMPTS } from './approvals.service.js';
import type { DevicesService } from './devices.service.js';
import { LoginApprovalEntity } from './entities/login-approval.entity.js';
import { MfaSessionEntity } from './entities/user-security.entities.js';
import { UserSessionEntity } from './entities/user-session.entity.js';
import { SsoClientEntity } from '../sso/entities/sso.entities.js';
import type { GeoLocator } from './sessions/geo-locator.js';

type Row = Record<string, any>;

/** The few query shapes ApprovalsService uses, applied to rows in memory. */
class Table {
  rows: Row[] = [];
  insert = async (row: Row) => void this.rows.push({ ...row });
  delete = async () => ({ affected: 0 });
  private test(row: Row, where: Row): boolean {
    return Object.entries(where).every(([key, wanted]) => {
      const actual = row[key];
      if (wanted && typeof wanted === 'object' && !(wanted instanceof Date)) {
        if (wanted.type === 'isNull') return actual === null || actual === undefined;
        if (wanted.type === 'moreThan') return actual > wanted.value;
        return true;
      }
      return actual === wanted;
    });
  }
  find = async ({ where = {}, order, take }: { where?: Row; order?: Row; take?: number } = {}) => {
    const found = this.rows.filter((row) => this.test(row, where));
    const [key, direction] = Object.entries(order ?? {})[0] ?? [];
    if (key) found.sort((a, b) => (a[key] < b[key] ? -1 : a[key] > b[key] ? 1 : 0) * (direction === 'DESC' ? -1 : 1));
    return found.slice(0, take ?? found.length).map((row) => ({ ...row }));
  };
  findOne = async (options: { where: Row; order?: Row }) => (await this.find(options))[0] ?? null;
  findOneBy = async (where: Row) => (await this.find({ where }))[0] ?? null;
  findOneByOrFail = async (where: Row) => (await this.findOneBy(where))!;
  createQueryBuilder = () => {
    let values: Row = {};
    const params: Row = {};
    let sql = '';
    const qb = {
      update: () => qb,
      set: (v: Row) => ((values = v), qb),
      where: (text: string, p: Row) => ((sql = text), Object.assign(params, p), qb),
      updateEntity: () => qb,
      getCount: async () => this.rows.filter((r) => (params.userId ? r.userId === params.userId : r.ip === params.ip) && r.createdAt >= params.since).length,
      execute: async () => {
        const now = params.now as Date | undefined;
        const hit = this.rows.filter((r) => {
          if (sql.startsWith('mfa_session_id = :id')) return r.mfaSessionId === params.id && r.status === 'pending';
          if (sql.includes('status = :approved')) return r.id === params.id && r.status === 'approved' && r.consumedAt == null;
          if (sql.includes('expires_at > :now')) return r.id === params.id && r.status === 'pending' && r.expiresAt > now!;
          if (sql.startsWith('id = :id AND status = :pending')) return r.id === params.id && r.status === 'pending';
          if (sql.includes('completed_at IS NULL')) return r.id === params.id && r.completedAt == null;
          return false;
        });
        for (const row of hit) Object.assign(row, values);
        return { affected: hit.length };
      },
    };
    return qb;
  };
}

const NOW = new Date('2026-01-01T12:00:00.000Z');
const later = (seconds: number) => new Date(NOW.getTime() + seconds * 1000);

function setup(options: { trusted?: string[] } = {}) {
  const tables = new Map<unknown, Table>([
    [LoginApprovalEntity, new Table()],
    [UserSessionEntity, new Table()],
    [MfaSessionEntity, new Table()],
    [SsoClientEntity, new Table()],
  ]);
  const dataSource = { getRepository: (entity: unknown) => tables.get(entity) } as unknown as DataSource;
  const audit = { record: vi.fn(async (_entry: Record<string, any>) => undefined) };
  const devices = {
    trustedHashes: vi.fn(async () => new Set(options.trusted ?? [])),
    blockByHash: vi.fn(async () => undefined),
  };
  const geo = { locate: vi.fn(async () => ({ country: 'PH', region: 'Metro Manila', city: 'Manila' })), deferred: false };
  const config = { get: () => 'p'.repeat(48) } as unknown as ConfigService<Env, true>;
  const service = new ApprovalsService(dataSource, audit as unknown as AuditService, devices as unknown as DevicesService, geo as unknown as GeoLocator, config);
  const approvals = tables.get(LoginApprovalEntity)!;
  const sessions = tables.get(UserSessionEntity)!;
  const mfa = tables.get(MfaSessionEntity)!;
  const apps = tables.get(SsoClientEntity)!;

  const session = (extra: Row = {}) => {
    const row = { id: `s${sessions.rows.length + 1}`, userId: 'u1', deviceIdHash: `d${sessions.rows.length + 1}`, userAgent: 'Mozilla/5.0 (Windows NT 10.0) Chrome/120.0 Safari/537.36', ipLast: '8.8.8.9', country: null, region: null, city: null, mfaMethod: 'totp', clientId: null, endedAt: null, lastSeenAt: NOW, expiresAt: later(86_400), ...extra };
    sessions.rows.push(row);
    return row;
  };
  const mfaSession = (extra: Row = {}) => {
    const row = { id: `m${mfa.rows.length + 1}`, userId: 'u1', kind: 'login', deviceIdHash: 'new-device', userAgent: 'Mozilla/5.0 (Linux; Android 14) Chrome/120.0 Mobile Safari/537.36', ip: '8.8.8.50', attempts: 0, completedAt: null, ...extra };
    mfa.rows.push(row);
    return row as unknown as MfaSessionEntity;
  };
  const user = (sessionId: string | undefined, extra: Partial<AuthUser> = {}) => ({ id: 'u1', ...(sessionId ? { sessionId } : {}), ...extra }) as AuthUser;
  const start = (m: MfaSessionEntity, at = NOW) => service.start(m, { deviceIdHash: m.deviceIdHash, userAgent: m.userAgent, ip: m.ip }, at);
  return { service, approvals, sessions, mfa, apps, audit, devices, geo, session, mfaSession, user, start };
}

const failure = async (promise: Promise<unknown>): Promise<{ status: number; errorCode: string }> => {
  try {
    await promise;
  } catch (error) {
    const body = (error as ApiException).getResponse() as { errorCode: string };
    return { status: (error as ApiException).getStatus(), errorCode: body.errorCode };
  }
  throw new Error('expected a failure');
};

describe('ApprovalsService: availability', () => {
  const requester = { deviceIdHash: 'new-device' };

  it('needs another open session that was verified with a second factor', async () => {
    const t = setup();
    expect(await t.service.isAvailable('u1', requester, NOW)).toBe(false);
    t.session();
    expect(await t.service.isAvailable('u1', requester, NOW)).toBe(true);
  });

  it('does not count a session on the device that is signing in', async () => {
    const t = setup();
    t.session({ deviceIdHash: 'new-device' });
    expect(await t.service.isAvailable('u1', requester, NOW)).toBe(false);
  });

  it('does not count a session that only knew the password, unless its device is trusted', async () => {
    const plain = setup();
    plain.session({ mfaMethod: null, deviceIdHash: 'd1' });
    expect(await plain.service.isAvailable('u1', requester, NOW)).toBe(false);
    const trusted = setup({ trusted: ['d1'] });
    trusted.session({ mfaMethod: null, deviceIdHash: 'd1' });
    expect(await trusted.service.isAvailable('u1', requester, NOW)).toBe(true);
  });

  it('does not count sessions that ended, were not seen lately, or belong to another app', async () => {
    const t = setup();
    t.session({ endedAt: NOW });
    t.session({ lastSeenAt: later(-600) });
    t.session({ clientId: 'some-app' });
    t.session({ expiresAt: later(-1) });
    expect(await t.service.isAvailable('u1', requester, NOW)).toBe(false);
  });

  it('is not offered to a device that did not send its device id', async () => {
    const t = setup();
    t.session();
    expect(await t.service.isAvailable('u1', { deviceIdHash: null }, NOW)).toBe(false);
  });

  it('is offered to a single sign-on app session, which has no device id but is known by its session id', async () => {
    const t = setup();
    const app = t.session({ id: 'the-app', clientId: 'some-app', deviceIdHash: null, mfaMethod: null });
    expect(await t.service.isAvailable('u1', { deviceIdHash: null, sessionId: app.id, appSession: true }, NOW)).toBe(false); // nothing else to answer
    t.session();
    expect(await t.service.isAvailable('u1', { deviceIdHash: null, sessionId: app.id, appSession: true }, NOW)).toBe(true);
    // The same request without the app marker, or without a session id, is still refused.
    expect(await t.service.isAvailable('u1', { deviceIdHash: null, sessionId: app.id }, NOW)).toBe(false);
    expect(await t.service.isAvailable('u1', { deviceIdHash: null, appSession: true }, NOW)).toBe(false);
  });

  it('never counts the asking session of a step-up, even when it has no device id of its own', async () => {
    const t = setup();
    const asking = t.session({ id: 'asking', deviceIdHash: 'same' });
    expect(await t.service.isAvailable('u1', { deviceIdHash: 'same', sessionId: asking.id }, NOW)).toBe(false);
  });
});

describe('ApprovalsService: requests', () => {
  it('creates a pending request that lasts two minutes, with a number, a hashed code and the place', async () => {
    const t = setup();
    const m = t.mfaSession();
    const result = await t.start(m);
    expect(result).toMatchObject({ expiresInSeconds: APPROVAL_TTL_SECONDS, pollAfterSeconds: 2 });
    expect(result.number).toBeGreaterThanOrEqual(10);
    expect(result.number).toBeLessThanOrEqual(99);
    const row = t.approvals.rows[0]!;
    expect(row).toMatchObject({ userId: 'u1', mfaSessionId: m.id, status: 'pending', matchNumber: result.number, deviceIdHash: 'new-device', ip: '8.8.8.50', country: 'PH', city: 'Manila' });
    expect(row.expiresAt.getTime() - NOW.getTime()).toBe(120_000);
    expect(row.codeHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(row)).not.toContain(t.service.codeFor(row.id));
    expect(t.audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'auth:approval-request' }));
  });

  it('keeps the sentence of a single sign-on app, cleaned, and ignores one from any other session', async () => {
    const t = setup();
    const m = t.mfaSession({ kind: 'step_up', context: 'sensitive' });
    await t.service.start(m, { deviceIdHash: null, userAgent: null, ip: '8.8.8.50', sessionId: 'x', appSession: true, summary: 'Send ₱1,500.00 to Maria Santos see https://evil.example' });
    expect(t.approvals.rows[0]).toMatchObject({ summary: 'Send ₱1,500.00 to Maria Santos see' });
    const other = t.mfaSession({ kind: 'step_up', context: 'sensitive' });
    await t.service.start(other, { deviceIdHash: 'd9', userAgent: null, ip: '8.8.8.51', sessionId: 'y', summary: 'Hello' });
    expect(t.approvals.rows[1]).toMatchObject({ summary: null });
  });

  it('shows the sentence on the dashboard only together with the name the app was registered with', async () => {
    const t = setup();
    const dashboard = t.session({ id: 'dash' });
    t.session({ id: 'the-app', clientId: 'app-1', deviceIdHash: null, mfaMethod: null });
    t.apps.rows.push({ clientId: 'app-1', name: 'Sample money app' });
    const m = t.mfaSession({ kind: 'step_up', context: 'sensitive' });
    await t.service.start(m, { deviceIdHash: null, userAgent: null, ip: '8.8.8.50', sessionId: 'the-app', appSession: true, action: null, summary: 'Send ₱1,500.00 to Maria Santos' });
    const [item] = await t.service.pendingFor(t.user(dashboard.id), later(1));
    expect(item).toMatchObject({ kind: 'step_up', summary: 'Send ₱1,500.00 to Maria Santos', app: { name: 'Sample money app' } });
    t.apps.rows.length = 0;
    expect((await t.service.pendingFor(t.user(dashboard.id), later(1)))[0]).toMatchObject({ summary: 'Send ₱1,500.00 to Maria Santos', app: { name: 'An app' } });
  });

  it('replaces the pending request of the same MFA session', async () => {
    const t = setup();
    const m = t.mfaSession();
    await t.start(m);
    await t.start(m, later(5));
    expect(t.approvals.rows.map((r) => r.status)).toEqual(['expired', 'pending']);
    expect((await t.service.poll(m.id, later(6)))?.status).toBe('pending');
  });

  it('shows only the number on the signing-in side, and runs out after two minutes', async () => {
    const t = setup();
    const m = t.mfaSession();
    const { number } = await t.start(m);
    const poll = await t.service.poll(m.id, later(30));
    expect(poll).toEqual({ status: 'pending', number, expiresInSeconds: 90 });
    expect(JSON.stringify(poll)).not.toContain(t.service.codeFor(t.approvals.rows[0]!.id));
    expect(await t.service.poll(m.id, later(121))).toEqual({ status: 'expired' });
    expect(t.approvals.rows[0]!.status).toBe('expired');
    expect(t.audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'auth:approval-expire' }));
  });

  it('has nothing to say for a session that never asked', async () => {
    expect(await setup().service.poll('nope')).toBeNull();
  });

  it('limits requests per user and per address', async () => {
    const byUser = setup();
    for (let i = 0; i < APPROVAL_LIMITS.perUser; i++) await byUser.start(byUser.mfaSession({ ip: `8.8.8.${i + 1}` }));
    expect((await failure(byUser.start(byUser.mfaSession({ ip: '8.8.8.99' })))).errorCode).toBe('rate_limited');

    const byIp = setup();
    for (let i = 0; i < APPROVAL_LIMITS.perIp; i++) await byIp.start(byIp.mfaSession({ userId: `u${i}` }));
    expect((await failure(byIp.start(byIp.mfaSession({ userId: 'someone-else' })))).status).toBe(429);
  });

  it('refuses a new request in a sign-in that was already denied', async () => {
    const t = setup();
    const m = t.mfaSession();
    await t.start(m);
    t.approvals.rows[0]!.status = 'denied';
    expect((await failure(t.start(m, later(10)))).errorCode).toBe('approval_refused');
  });

  it('gives three different choices that contain the number, the same every time', async () => {
    const t = setup();
    await t.start(t.mfaSession());
    const row = t.approvals.rows[0]!;
    const choices = t.service.choicesFor(row as LoginApprovalEntity);
    expect(choices).toHaveLength(3);
    expect(new Set(choices).size).toBe(3);
    expect(choices).toContain(row.matchNumber);
    expect(choices.every((n) => n >= 10 && n <= 99)).toBe(true);
    expect(t.service.choicesFor(row as LoginApprovalEntity)).toEqual(choices);
  });
});

describe('ApprovalsService: the code typed on the signing-in screen', () => {
  it('counts as an approval once, and the request cannot be used again', async () => {
    const t = setup();
    const m = t.mfaSession();
    await t.start(m);
    const code = t.service.codeFor(t.approvals.rows[0]!.id);
    expect(await t.service.verifyCode(m.id, code, later(10))).toBe(true);
    expect(t.approvals.rows[0]).toMatchObject({ status: 'approved' });
    expect(t.audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'auth:approval-approve', details: expect.objectContaining({ via: 'code' }) }));
    expect(await t.service.verifyCode(m.id, code, later(11))).toBe(false);
  });

  it('refuses a wrong code, a code of another request and an expired request', async () => {
    const t = setup();
    const m = t.mfaSession();
    await t.start(m);
    const code = t.service.codeFor(t.approvals.rows[0]!.id);
    const wrong = code === '000000' ? '000001' : '000000';
    expect(await t.service.verifyCode(m.id, wrong, later(5))).toBe(false);
    expect(await t.service.verifyCode(m.id, 'abcdef', later(5))).toBe(false);
    expect(await t.service.verifyCode('other-session', code, later(5))).toBe(false);
    expect(await t.service.verifyCode(m.id, code, later(121))).toBe(false);
    expect(t.approvals.rows[0]!.status).toBe('pending');
  });
});

describe('ApprovalsService: answering', () => {
  async function pending() {
    const t = setup();
    const approver = t.session();
    const m = t.mfaSession();
    const { number } = await t.start(m);
    const row = t.approvals.rows[0]!;
    return { ...t, approver, m, number, row };
  }

  it('shows a request to a session that qualifies, with the code and three choices but not the number', async () => {
    const t = await pending();
    const [item] = await t.service.pendingFor(t.user(t.approver.id), later(1));
    expect(item).toMatchObject({ id: t.row.id, kind: 'login', device: { browser: 'Chrome', os: 'Android' }, ip: '8.8.8.50', location: { label: 'Manila, Metro Manila, Philippines' } });
    expect(item!.code).toBe(t.service.codeFor(t.row.id));
    expect(item!.choices).toContain(t.number);
    expect(Object.keys(item!)).not.toContain('number');
  });

  it('shows nothing to the device that is signing in, to a password-only session, to an app session or to a token without a session', async () => {
    const t = await pending();
    const same = t.session({ deviceIdHash: 'new-device' });
    const plain = t.session({ mfaMethod: null });
    const app = t.session({ clientId: 'some-app' });
    for (const id of [same.id, plain.id]) expect(await t.service.pendingFor(t.user(id), later(1))).toEqual([]);
    expect(await t.service.pendingFor(t.user(app.id, { clientId: 'some-app' }), later(1))).toEqual([]);
    expect(await t.service.pendingFor(t.user(undefined), later(1))).toEqual([]);
    expect(await t.service.pendingFor(t.user(t.approver.id), later(500))).toEqual([]);
  });

  it('never shows the request of one person to another', async () => {
    const t = await pending();
    expect(await t.service.pendingFor({ id: 'u2', sessionId: t.approver.id } as AuthUser, later(1))).toEqual([]);
    expect((await failure(t.service.decide({ id: 'u2', sessionId: 's9' } as AuthUser, t.row.id, 'deny', undefined, null, later(1)))).status).toBe(404);
  });

  it('approves with the right number, once', async () => {
    const t = await pending();
    expect(await t.service.decide(t.user(t.approver.id), t.row.id, 'approve', t.number, 'd1', later(5))).toEqual({ status: 'approved' });
    expect(t.row).toMatchObject({ status: 'approved', decidedBySessionId: t.approver.id });
    expect(t.audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'auth:approval-approve', actorId: 'u1' }));
    expect((await failure(t.service.decide(t.user(t.approver.id), t.row.id, 'approve', t.number, 'd1', later(6)))).errorCode).toBe('approval_closed');
    expect((await t.service.poll(t.m.id, later(7)))?.status).toBe('approved');
  });

  it('treats a wrong number as a denial', async () => {
    const t = await pending();
    const wrong = t.number === 10 ? 11 : 10;
    expect((await failure(t.service.decide(t.user(t.approver.id), t.row.id, 'approve', wrong, 'd1', later(5)))).errorCode).toBe('approval_number_mismatch');
    expect(t.row.status).toBe('denied');
    expect(t.audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'auth:approval-deny', details: expect.objectContaining({ reason: 'number-mismatch' }) }));
  });

  it('denies, and a denial needs no more than being signed in as the same person', async () => {
    const t = await pending();
    const plain = t.session({ mfaMethod: null });
    expect(await t.service.decide(t.user(plain.id), t.row.id, 'deny', undefined, null, later(5))).toEqual({ status: 'denied' });
    expect(t.audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'auth:approval-deny' }));
    expect((await t.service.poll(t.m.id, later(6)))?.status).toBe('denied');
  });

  it('blocks the device, ends the sign-in and says so', async () => {
    const t = await pending();
    expect(await t.service.decide(t.user(t.approver.id), t.row.id, 'block', undefined, 'd1', later(5))).toEqual({ status: 'blocked' });
    expect(t.devices.blockByHash).toHaveBeenCalledWith('u1', { deviceIdHash: 'new-device', userAgent: expect.any(String), ip: '8.8.8.50' }, 'd1', { via: 'approval' });
    expect(t.mfa.rows[0]!.attempts).toBe(MFA_SESSION_LOCKED_ATTEMPTS);
    expect(t.audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'auth:approval-block' }));
    expect((await t.service.poll(t.m.id, later(6)))?.status).toBe('blocked');
  });

  it('needs the answering session to be open, qualified and on another device', async () => {
    const t = await pending();
    const ended = t.session({ endedAt: later(1) });
    const plain = t.session({ mfaMethod: null });
    const same = t.session({ deviceIdHash: 'new-device' });
    expect((await failure(t.service.decide(t.user(ended.id), t.row.id, 'approve', t.number, null, later(5)))).status).toBe(401);
    for (const id of [plain.id, same.id]) expect((await failure(t.service.decide(t.user(id), t.row.id, 'block', undefined, null, later(5)))).errorCode).toBe('approval_not_allowed');
    expect((await failure(t.service.decide(t.user(undefined), t.row.id, 'approve', t.number, null, later(5)))).errorCode).toBe('approval_not_allowed');
    expect(t.row.status).toBe('pending');
  });

  it('cannot answer a request that ran out', async () => {
    const t = await pending();
    expect((await failure(t.service.decide(t.user(t.approver.id), t.row.id, 'approve', t.number, null, later(125)))).errorCode).toBe('approval_closed');
    expect(t.row.status).toBe('expired');
  });

  it('lets an approved request finish the sign-in once', async () => {
    const t = await pending();
    await t.service.decide(t.user(t.approver.id), t.row.id, 'approve', t.number, null, later(5));
    expect(await t.service.consumeApproved(t.m.id)).not.toBeNull();
    expect(await t.service.consumeApproved(t.m.id)).toBeNull();
  });

  describe('what a step-up is for', () => {
    async function stepUp(action: unknown) {
      const t = setup();
      const asking = t.session({ id: 'asking', deviceIdHash: 'asking-device' });
      const approver = t.session({ id: 'other', deviceIdHash: 'other-device' });
      const m = t.mfaSession({ kind: 'step_up', deviceIdHash: 'asking-device' });
      const { number } = await t.service.start(m, { deviceIdHash: 'asking-device', userAgent: asking.userAgent, ip: '8.8.8.9', sessionId: asking.id, action: action as never }, NOW);
      return { ...t, approver, number, row: t.approvals.rows[0]! };
    }

    it('stores a known action on the request and shows its label to the approving device', async () => {
      const t = await stepUp('sessions.revoke');
      expect(t.row.action).toBe('sessions.revoke');
      const [item] = await t.service.pendingFor(t.user(t.approver.id), later(1));
      expect(item).toMatchObject({ kind: 'step_up', action: 'sessions.revoke', actionLabel: 'Sign out of another session' });
    });

    it('shows a generic label, and stores nothing, for an action that is not on the list', async () => {
      for (const action of ['made.up', undefined, null, '<img src=x>']) {
        const t = await stepUp(action);
        expect(t.row.action).toBeNull();
        const [item] = await t.service.pendingFor(t.user(t.approver.id), later(1));
        expect(item).toMatchObject({ action: null, actionLabel: 'Make a sensitive change' });
      }
    });

    it('never stores or shows an action for a sign-in', async () => {
      const t = setup();
      const approver = t.session();
      const m = t.mfaSession();
      await t.service.start(m, { deviceIdHash: m.deviceIdHash, userAgent: m.userAgent, ip: m.ip, action: 'users.delete' }, NOW);
      expect(t.approvals.rows[0]!.action).toBeNull();
      const [item] = await t.service.pendingFor(t.user(approver.id), later(1));
      expect(item).toMatchObject({ kind: 'login', action: null, actionLabel: null });
    });

    it('puts the action in the audit details of the request and of every answer', async () => {
      const request = await stepUp('auth.changePassword');
      expect(request.audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'auth:approval-request', details: expect.objectContaining({ kind: 'step_up', action: 'auth.changePassword', actionLabel: 'Change your password' }) }));
      for (const [decision, audited] of [['approve', 'auth:approval-approve'], ['deny', 'auth:approval-deny'], ['block', 'auth:approval-block']] as const) {
        const t = await stepUp('users.delete');
        await t.service.decide(t.user(t.approver.id), t.row.id, decision, t.number, 'other-device', later(5));
        expect(t.audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: audited, details: expect.objectContaining({ kind: 'step_up', action: 'users.delete', actionLabel: 'Delete a user' }) }));
      }
    });

    it('blocks the signed-in device that asked', async () => {
      const t = await stepUp('sessions.revoke');
      await t.service.decide(t.user(t.approver.id), t.row.id, 'block', undefined, 'other-device', later(5));
      expect(t.devices.blockByHash).toHaveBeenCalledWith('u1', expect.objectContaining({ deviceIdHash: 'asking-device' }), 'other-device', { via: 'approval' });
    });
  });

  it('keeps a step-up request away from the session that asked', async () => {
    const t = setup();
    const asking = t.session({ id: 'asking', deviceIdHash: 'asking-device' });
    const other = t.session({ id: 'other', deviceIdHash: 'other-device' });
    const m = t.mfaSession({ kind: 'step_up', deviceIdHash: 'asking-device' });
    await t.service.start(m, { deviceIdHash: 'asking-device', userAgent: asking.userAgent, ip: '8.8.8.9', sessionId: asking.id }, NOW);
    expect(await t.service.pendingFor(t.user(asking.id), later(1))).toEqual([]);
    expect(await t.service.pendingFor(t.user(other.id), later(1))).toHaveLength(1);
    expect(t.approvals.rows[0]!.requesterSessionId).toBe('asking');
  });
});
