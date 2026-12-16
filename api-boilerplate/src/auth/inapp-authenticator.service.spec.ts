import type { ConfigService } from '@nestjs/config';
import type { DataSource } from 'typeorm';
import type { AuditService } from '../audit/audit.service.js';
import { DEFAULT_SETTINGS } from '../settings/settings.schemas.js';
import type { SettingsService } from '../settings/settings.service.js';
import type { AuthUser } from './auth-user.js';
import type { ApprovalsService } from './approvals.service.js';
import { UserSecuritySettingsEntity } from './entities/user-security.entities.js';
import { UserSessionEntity } from './entities/user-session.entity.js';
import { INAPP_MAX_SESSIONS, INAPP_PERIOD_SECONDS, InAppAuthenticatorService } from './inapp-authenticator.service.js';

const NOW = new Date('2026-01-01T00:00:10.000Z');
const LATER = new Date(NOW.getTime() + INAPP_PERIOD_SECONDS * 1000);

type Session = Partial<UserSessionEntity> & { id: string };

const session = (row: Session): UserSessionEntity =>
  ({ userId: 'u1', deviceIdHash: `dev-${row.id}`, clientId: null, mfaMethod: 'totp', endedAt: null, expiresAt: new Date(NOW.getTime() + 3_600_000), inappUsedStep: null, ...row }) as UserSessionEntity;

function setup(options: { on?: boolean; sessions?: Session[]; features?: Record<string, boolean>; allowed?: boolean } = {}) {
  const rows = (options.sessions ?? []).map(session);
  const settingsRow = { userId: 'u1', inappAuthenticator: options.on ?? true };
  const savedRepo = {
    rows: [settingsRow] as Record<string, unknown>[],
    findOneBy: vi.fn(async () => settingsRow),
    existsBy: vi.fn(async () => true),
    insert: vi.fn(async () => undefined),
    update: vi.fn(async (_where: unknown, values: Record<string, unknown>) => void Object.assign(settingsRow, values)),
  };
  const sessionRepo = {
    findOneBy: vi.fn(async (where: { id: string }) => rows.find((r) => r.id === where.id) ?? null),
    createQueryBuilder: () => {
      const state: { values?: { inappUsedStep: number }; params?: { id: string; step: number } } = {};
      const qb = {
        update: () => qb,
        set: (values: { inappUsedStep: number }) => ((state.values = values), qb),
        where: (_sql: string, params: { id: string; step: number }) => ((state.params = params), qb),
        updateEntity: () => qb,
        // The same condition as the SQL: only a step later than the last one used wins.
        execute: async () => {
          const row = rows.find((r) => r.id === state.params!.id);
          if (!row || (row.inappUsedStep !== null && row.inappUsedStep >= state.params!.step)) return { affected: 0 };
          row.inappUsedStep = state.values!.inappUsedStep;
          return { affected: 1 };
        },
      };
      return qb;
    },
  };
  const dataSource = { getRepository: (entity: unknown) => (entity === UserSecuritySettingsEntity ? savedRepo : entity === UserSessionEntity ? sessionRepo : undefined) };
  const approvals = {
    answeringSessions: vi.fn(async () => rows.filter((r) => r.clientId === null && r.endedAt === null)),
    mayAnswer: vi.fn(async (row: UserSessionEntity) => row.clientId === null && row.endedAt === null),
  };
  const policy = structuredClone(DEFAULT_SETTINGS.security.mfa);
  if (options.allowed === false) for (const c of Object.values(policy.contexts)) c.allowedMethods = ['totp'];
  const settings = {
    featureState: vi.fn(async (key: string) => ({ enabled: options.features?.[key] ?? true })),
    mfaPolicy: vi.fn(async () => policy),
  };
  const audit = { record: vi.fn(async (_event: { action: string }) => undefined) };
  const config = { get: () => 'p'.repeat(32) };
  const service = new InAppAuthenticatorService(dataSource as unknown as DataSource, approvals as unknown as ApprovalsService, settings as unknown as SettingsService, audit as unknown as AuditService, config as unknown as ConfigService<never, true>);
  return { service, rows, savedRepo, approvals, settings, audit };
}

const user = (sessionId: string, extra: Partial<AuthUser> = {}) => ({ id: 'u1', sessionId, clientId: undefined, ...extra }) as unknown as AuthUser;
const step = (service: InAppAuthenticatorService, at = NOW) => service.stepAt(at);
const login = (deviceIdHash: string | null) => ({ kind: 'login' as const, deviceIdHash });
const stepUp = (sessionId: string) => ({ kind: 'step_up' as const, sessionId, deviceIdHash: `dev-${sessionId}` });

describe('InAppAuthenticatorService: the code', () => {
  it('is 6 digits, steady inside a step, and different per session, user and step', () => {
    const { service } = setup();
    const code = service.codeFor('u1', 's1', 100);
    expect(code).toMatch(/^\d{6}$/);
    expect(service.codeFor('u1', 's1', 100)).toBe(code);
    const others = [service.codeFor('u1', 's2', 100), service.codeFor('u2', 's1', 100), service.codeFor('u1', 's1', 101)];
    expect(others.every((other) => other !== code)).toBe(true);
  });

  it('does not depend on the parts running together', () => {
    const { service } = setup();
    expect(service.codeFor('u1', 's1', 11)).not.toBe(service.codeFor('u1s', '1', 11));
  });

  it('shows the code of the calling session with its countdown', async () => {
    const { service } = setup({ sessions: [{ id: 's1' }] });
    const shown = await service.show(user('s1'), NOW);
    expect(shown).toEqual({ code: service.codeFor('u1', 's1', step(service)), expiresInSeconds: 20, periodSeconds: 30 });
    expect((await service.show(user('s1'), new Date(NOW.getTime() + 20_000))).code).toBe(service.codeFor('u1', 's1', step(service) + 1));
  });

  it('refuses an app session, a session that may not answer, and a person who has it off or not allowed', async () => {
    const { service, approvals } = setup({ sessions: [{ id: 's1' }, { id: 'app', clientId: 'a' }] });
    await expect(service.show(user('app', { clientId: 'a' } as Partial<AuthUser>), NOW)).rejects.toMatchObject({ status: 403 });
    approvals.mayAnswer.mockResolvedValueOnce(false);
    await expect(service.show(user('s1'), NOW)).rejects.toMatchObject({ response: { errorCode: 'inapp_not_allowed' } });
    await expect(setup({ on: false, sessions: [{ id: 's1' }] }).service.show(user('s1'), NOW)).rejects.toMatchObject({ response: { errorCode: 'inapp_off' } });
    await expect(setup({ allowed: false, sessions: [{ id: 's1' }] }).service.show(user('s1'), NOW)).rejects.toMatchObject({ response: { errorCode: 'inapp_off' } });
    await expect(setup({ features: { 'mfa.inapp': false }, sessions: [{ id: 's1' }] }).service.show(user('s1'), NOW)).rejects.toMatchObject({ status: 503 });
  });
});

describe('InAppAuthenticatorService: checking a typed code', () => {
  it('accepts the code of another session for a step-up, for this and the previous step', async () => {
    const { service } = setup({ sessions: [{ id: 'a' }, { id: 'b' }] });
    expect(await service.verifyCode('u1', stepUp('a'), service.codeFor('u1', 'b', step(service)), NOW)).toBe(true);
    const second = setup({ sessions: [{ id: 'a' }, { id: 'b' }] });
    expect(await second.service.verifyCode('u1', stepUp('a'), second.service.codeFor('u1', 'b', step(second.service) - 1), NOW)).toBe(true);
    const third = setup({ sessions: [{ id: 'a' }, { id: 'b' }] });
    expect(await third.service.verifyCode('u1', stepUp('a'), third.service.codeFor('u1', 'b', step(third.service) - 2), NOW)).toBe(false);
    expect(await third.service.verifyCode('u1', stepUp('a'), third.service.codeFor('u1', 'b', step(third.service) + 1), NOW)).toBe(false);
  });

  it('refuses the session that asks: it can never confirm itself with the code it shows', async () => {
    const { service } = setup({ sessions: [{ id: 'a' }, { id: 'b' }] });
    expect(await service.verifyCode('u1', stepUp('a'), service.codeFor('u1', 'a', step(service)), NOW)).toBe(false);
    // Even when it is the only session.
    const alone = setup({ sessions: [{ id: 'a' }] });
    expect(await alone.service.verifyCode('u1', stepUp('a'), alone.service.codeFor('u1', 'a', step(alone.service)), NOW)).toBe(false);
  });

  it('refuses a sign-in from the same device as the session that shows the code, and one that sends no device id', async () => {
    const { service } = setup({ sessions: [{ id: 'a', deviceIdHash: 'same' }, { id: 'b', deviceIdHash: 'other' }] });
    expect(await service.verifyCode('u1', login('same'), service.codeFor('u1', 'a', step(service)), NOW)).toBe(false);
    expect(await service.verifyCode('u1', login(null), service.codeFor('u1', 'b', step(service)), NOW)).toBe(false);
    expect(await service.verifyCode('u1', login('same'), service.codeFor('u1', 'b', step(service)), NOW)).toBe(true);
  });

  it('refuses the code of a session that may not show one (an app session, or one that ended)', async () => {
    const { service } = setup({ sessions: [{ id: 'a' }, { id: 'app', clientId: 'x' }, { id: 'gone', endedAt: NOW }] });
    for (const id of ['app', 'gone']) expect(await service.verifyCode('u1', stepUp('a'), service.codeFor('u1', id, step(service)), NOW)).toBe(false);
  });

  it('refuses everything when the person has it off', async () => {
    const { service } = setup({ on: false, sessions: [{ id: 'a' }, { id: 'b' }] });
    expect(await service.verifyCode('u1', stepUp('a'), service.codeFor('u1', 'b', step(service)), NOW)).toBe(false);
    expect(await service.isAvailable('u1', stepUp('a'), NOW)).toBe(false);
  });

  it('works once: the same code is refused again, and so is an older step of that session', async () => {
    const { service } = setup({ sessions: [{ id: 'a' }, { id: 'b' }] });
    const code = service.codeFor('u1', 'b', step(service));
    expect(await service.verifyCode('u1', stepUp('a'), code, NOW)).toBe(true);
    expect(await service.verifyCode('u1', stepUp('a'), code, NOW)).toBe(false);
    expect(await service.verifyCode('u1', stepUp('a'), service.codeFor('u1', 'b', step(service) - 1), NOW)).toBe(false);
    // The next step shows a new code, which works.
    expect(await service.verifyCode('u1', stepUp('a'), service.codeFor('u1', 'b', step(service, LATER)), LATER)).toBe(true);
  });

  it('lets only one of two racing requests spend the code (the conditional update)', async () => {
    const { service } = setup({ sessions: [{ id: 'a' }, { id: 'b' }] });
    const code = service.codeFor('u1', 'b', step(service));
    const results = await Promise.all([service.verifyCode('u1', stepUp('a'), code, NOW), service.verifyCode('u1', stepUp('a'), code, NOW)]);
    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it('refuses a wrong or badly shaped code', async () => {
    const { service } = setup({ sessions: [{ id: 'a' }, { id: 'b' }] });
    const right = service.codeFor('u1', 'b', step(service));
    const wrong = right === '000000' ? '000001' : '000000';
    for (const code of [wrong, '', '12345', '1234567', 'abcdef', `${right} `, ' ']) expect(await service.verifyCode('u1', stepUp('a'), code, NOW)).toBe(false);
  });

  it('compares at most a fixed number of sessions', async () => {
    const sessions = Array.from({ length: INAPP_MAX_SESSIONS + 5 }, (_, i) => ({ id: `s${i}` }));
    const { service } = setup({ sessions });
    const eligible = await service.eligibleSessions('u1', stepUp('x'), NOW);
    expect(eligible).toHaveLength(INAPP_MAX_SESSIONS);
    const beyond = `s${INAPP_MAX_SESSIONS + 2}`;
    expect(await service.verifyCode('u1', stepUp('x'), service.codeFor('u1', beyond, step(service)), NOW)).toBe(false);
  });

  it('uses the sessions that may answer an approval, the same rule', async () => {
    const { service, approvals } = setup({ sessions: [{ id: 'a' }, { id: 'b' }] });
    await service.isAvailable('u1', stepUp('a'), NOW);
    expect(approvals.answeringSessions).toHaveBeenCalledWith('u1', NOW);
  });
});

describe('InAppAuthenticatorService: the switch', () => {
  it('turns on and off, audits both, and never puts a code in the audit', async () => {
    const { service, audit, savedRepo } = setup({ on: false });
    expect(await service.setEnabled(user('s1'), true)).toEqual({ enabled: true });
    expect(await service.setEnabled(user('s1'), false)).toEqual({ enabled: false });
    expect(savedRepo.update).toHaveBeenCalledTimes(2);
    expect(audit.record.mock.calls.map(([event]) => event.action)).toEqual(['auth:inapp-authenticator-on', 'auth:inapp-authenticator-off']);
    expect(JSON.stringify(audit.record.mock.calls)).not.toMatch(/\d{6}/);
  });

  it('does nothing and audits nothing when it is already so', async () => {
    const { service, audit } = setup({ on: true });
    await service.setEnabled(user('s1'), true);
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('refuses an app session, and turning on when the organization or the feature switch does not allow it', async () => {
    const { service } = setup({ on: false });
    await expect(service.setEnabled(user('app', { clientId: 'a' } as Partial<AuthUser>), false)).rejects.toMatchObject({ response: { errorCode: 'app_session_not_allowed' } });
    await expect(setup({ on: false, allowed: false }).service.setEnabled(user('s1'), true)).rejects.toMatchObject({ response: { errorCode: 'mfa_method_unavailable' } });
    await expect(setup({ on: false, features: { 'mfa.inapp': false } }).service.setEnabled(user('s1'), true)).rejects.toMatchObject({ status: 503 });
  });

  it('can always be turned off, even when it is no longer allowed', async () => {
    const { service } = setup({ on: true, allowed: false, features: { 'mfa.inapp': false } });
    expect(await service.setEnabled(user('s1'), false)).toEqual({ enabled: false });
  });
});
