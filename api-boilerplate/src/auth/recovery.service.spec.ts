import { ConflictException, ForbiddenException, NotFoundException, UnauthorizedException } from '@nestjs/common';
import type { SessionsService } from './sessions/sessions.service.js';
import type { AccessControlService } from '../access-control/access-control.service.js';
import type { AuditService } from '../audit/audit.service.js';
import { UserEntity } from '../users/entities/user.entity.js';
import type { AuthUser } from './auth-user.js';
import { AccountRecoveryRequestEntity } from './entities/account-tokens.entities.js';
import { MfaSessionEntity } from './entities/user-security.entities.js';
import { fakeDb } from './identity-test-support.js';
import type { MfaResetPort, MfaSessionPort, NotifierPort } from './identity-ports.js';
import { RateLimitedException } from './rate-limited.exception.js';
import { RECOVERY_TTL_MS, RecoveryService } from './recovery.service.js';
import type { RoleCatalog } from './role-catalog.service.js';

vi.mock('../common/web-url.js', () => ({ webUrl: (path: string) => `https://web.example.com${path}` }));

const DAY = 86_400_000;
const admin = { id: 'admin-1', level: 500 } as AuthUser;

function setup() {
  const db = fakeDb(UserEntity, AccountRecoveryRequestEntity, MfaSessionEntity);
  const users = db.table(UserEntity);
  const requests = db.table(AccountRecoveryRequestEntity);
  users.rows.push({
    id: 'u1', email: 'ann@example.com', firstName: 'Ann', lastName: 'Lee', status: 'active',
    phone: '+639171234567', phoneVerifiedAt: new Date(), roles: [{ id: 'r', level: 100 }], department: null, createdById: null,
  });
  users.onSelect = () => [{ id: 'admin-1', email: 'admin@example.com', firstName: 'Ada' }];
  db.table(MfaSessionEntity).onUpdate = () => 1;
  requests.onUpdate = (values, params) => {
    const row = requests.rows.find((r) => r.id === params.id && r.status === 'open');
    if (row) Object.assign(row, values);
    return row ? 1 : 0;
  };
  const audit = { record: vi.fn(async (_entry: unknown, _manager?: unknown) => undefined) };
  const access = { enforce: vi.fn(async (..._args: unknown[]) => ({ allowed: true })) };
  const tokens = { revokeAll: vi.fn(async (_id: string) => undefined) };
  const notifier = { send: vi.fn(async (_input: unknown) => undefined) };
  const mfaSessions = { resolveUserId: vi.fn(async (t: string) => (t === 'good-token' ? 'u1' : null)) };
  const mfaReset = { resetAll: vi.fn(async (_id: string) => undefined) };
  const catalog = { roles: vi.fn(async () => new Map([['ar', { id: 'ar', grants: [{ permission: 'users:*', condition: null }] }]])) };
  const service = new RecoveryService(
    db.dataSource,
    audit as unknown as AuditService,
    access as unknown as AccessControlService,
    tokens as unknown as SessionsService,
    notifier as unknown as NotifierPort,
    mfaSessions as unknown as MfaSessionPort,
    mfaReset as unknown as MfaResetPort,
    catalog as unknown as RoleCatalog,
  );
  return { service, users, requests, audit, access, tokens, notifier, mfaReset };
}

const open = (overrides: Record<string, unknown> = {}) => ({
  id: 'req-1', userId: 'u1', status: 'open', reason: 'Lost my phone', requestedIp: null, decidedById: null, decidedAt: null, createdAt: new Date(), ...overrides,
});

describe('RecoveryService.request', () => {
  it('opens a request from a valid mfaToken and emails the user and the admins', async () => {
    const { service, requests, notifier, audit } = setup();
    await service.request('good-token', 'Lost my phone and codes', '1.1.1.1');
    expect(requests.rows).toHaveLength(1);
    expect(requests.rows[0]).toMatchObject({ userId: 'u1', status: 'open', reason: 'Lost my phone and codes', requestedIp: '1.1.1.1' });
    const sent = notifier.send.mock.calls.map(([m]) => m as { to: string; template: string });
    expect(sent).toEqual([
      expect.objectContaining({ to: 'ann@example.com', template: 'notification' }),
      expect.objectContaining({ to: 'admin@example.com', template: 'recovery-request-admin' }),
    ]);
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'auth:recovery-request', resourceType: 'users', resourceId: 'u1' }), expect.anything());
  });

  it('rejects an unknown mfaToken', async () => {
    const { service, requests } = setup();
    await expect(service.request('bad', 'Lost my phone and codes', '1.1.1.1')).rejects.toBeInstanceOf(UnauthorizedException);
    expect(requests.rows).toHaveLength(0);
  });

  it('does not open a second request while one is open, but starts a new one after 7 days', async () => {
    const { service, requests } = setup();
    await service.request('good-token', 'Lost my phone and codes', '1.1.1.1');
    await service.request('good-token', 'Lost my phone and codes', '1.1.1.1');
    expect(requests.rows).toHaveLength(1);
    requests.rows[0]!.createdAt = new Date(Date.now() - RECOVERY_TTL_MS - DAY);
    await service.request('good-token', 'Lost my phone and codes', '1.1.1.1');
    expect(requests.rows.map((r) => r.status)).toEqual(['expired', 'open']);
  });

  it('limits requests per IP', async () => {
    const { service } = setup();
    for (let i = 0; i < 5; i++) await service.request('good-token', 'Lost my phone and codes', '7.7.7.7');
    await expect(service.request('good-token', 'Lost my phone and codes', '7.7.7.7')).rejects.toBeInstanceOf(RateLimitedException);
  });
});

describe('RecoveryService.approve', () => {
  it('removes every MFA method, ends sessions, audits both events and tells the user by email and SMS', async () => {
    const { service, requests, users, mfaReset, tokens, audit, notifier } = setup();
    requests.rows.push(open());
    await service.approve(admin, 'req-1');
    expect(requests.rows[0]).toMatchObject({ status: 'approved', decidedById: 'admin-1' });
    expect(mfaReset.resetAll).toHaveBeenCalledWith('u1', expect.anything());
    expect(tokens.revokeAll).toHaveBeenCalledWith('u1', 'mfa_reset');
    expect(users.rows[0]!.sessionsValidAfter).toBeInstanceOf(Date);
    const actions = audit.record.mock.calls.map(([e]) => (e as { action: string }).action);
    expect(actions).toEqual(['users:reset-mfa', 'auth:recovery-decision']);
    expect(audit.record.mock.calls[0]![0]).toMatchObject({ actorId: 'admin-1', resourceType: 'users', resourceId: 'u1' });
    const sent = notifier.send.mock.calls.map(([m]) => m as { channel: string; data: { decision: string } });
    expect(sent.map((m) => m.channel)).toEqual(['email', 'sms']);
    expect(sent.every((m) => m.data.decision === 'approved')).toBe(true);
  });

  it('requires the actor to outrank the user', async () => {
    const { service, requests, mfaReset } = setup();
    requests.rows.push(open());
    await expect(service.approve({ ...admin, level: 100 }, 'req-1')).rejects.toBeInstanceOf(ForbiddenException);
    expect(mfaReset.resetAll).not.toHaveBeenCalled();
    expect(requests.rows[0]!.status).toBe('open');
  });

  it('refuses to decide your own request and checks the access policy', async () => {
    const { service, requests, access } = setup();
    requests.rows.push(open());
    await expect(service.approve({ ...admin, id: 'u1' }, 'req-1')).rejects.toBeInstanceOf(ForbiddenException);
    access.enforce.mockRejectedValue(new ForbiddenException('denied by policy'));
    await expect(service.approve(admin, 'req-1')).rejects.toThrow('denied by policy');
    expect(access.enforce).toHaveBeenCalledWith(admin, 'users:reset-mfa', expect.objectContaining({ id: 'u1' }), 'u1');
  });

  it('answers 404 for unknown requests and 409 for decided or expired ones', async () => {
    const { service, requests, mfaReset } = setup();
    await expect(service.approve(admin, 'nope')).rejects.toBeInstanceOf(NotFoundException);
    requests.rows.push(open({ status: 'rejected' }));
    await expect(service.approve(admin, 'req-1')).rejects.toBeInstanceOf(ConflictException);
    requests.rows[0] = open({ createdAt: new Date(Date.now() - RECOVERY_TTL_MS - DAY) });
    requests.update.mockImplementation(async (_where, values) => void Object.assign(requests.rows[0]!, values));
    await expect(service.approve(admin, 'req-1')).rejects.toBeInstanceOf(ConflictException);
    expect(mfaReset.resetAll).not.toHaveBeenCalled();
  });

  it('cannot be approved twice', async () => {
    const { service, requests, mfaReset } = setup();
    requests.rows.push(open());
    await service.approve(admin, 'req-1');
    await expect(service.approve(admin, 'req-1')).rejects.toBeInstanceOf(ConflictException);
    expect(mfaReset.resetAll).toHaveBeenCalledTimes(1);
  });
});

describe('RecoveryService.reject', () => {
  it('declines without touching MFA, audits and notifies', async () => {
    const { service, requests, mfaReset, audit, notifier, tokens } = setup();
    requests.rows.push(open());
    await service.reject(admin, 'req-1');
    expect(requests.rows[0]).toMatchObject({ status: 'rejected', decidedById: 'admin-1' });
    expect(mfaReset.resetAll).not.toHaveBeenCalled();
    expect(tokens.revokeAll).not.toHaveBeenCalled();
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'auth:recovery-decision', details: expect.objectContaining({ decision: 'rejected' }) }));
    expect(notifier.send).toHaveBeenCalledTimes(2);
  });

  it('applies the same rank rule', async () => {
    const { service, requests } = setup();
    requests.rows.push(open());
    await expect(service.reject({ ...admin, level: 100 }, 'req-1')).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('RecoveryService.list', () => {
  it('lists requests with the user and an expiry 7 days after creation', async () => {
    const { service, requests } = setup();
    const created = new Date('2026-12-01T00:00:00Z');
    requests.rows.push(open({ createdAt: created }));
    requests.update.mockImplementation(async () => undefined);
    const page = await service.list({ page: 1, limit: 20 });
    expect(page.items[0]).toMatchObject({ id: 'req-1', email: 'ann@example.com', status: 'open', expiresAt: new Date(created.getTime() + 7 * DAY).toISOString() });
    expect(page.total).toBe(1);
  });
});
