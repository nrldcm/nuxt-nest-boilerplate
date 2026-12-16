import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import type { SessionsService } from '../auth/sessions/sessions.service.js';
import type { AccessControlService } from '../access-control/access-control.service.js';
import type { AuditService } from '../audit/audit.service.js';
import type { AuthUser, Grant } from '../auth/auth-user.js';
import { EmailVerificationTokenEntity, PasswordResetTokenEntity } from '../auth/entities/account-tokens.entities.js';
import { fakeDb } from '../auth/identity-test-support.js';
import type { NotifierPort, SettingsPort, SignupSettings } from '../auth/identity-ports.js';
import { UserIdentityEntity } from '../auth/oauth/entities/oauth.entities.js';
import { RoleEntity } from '../roles/entities/role.entity.js';
import { UserEntity } from './entities/user.entity.js';
import { UserApprovalService } from './user-approval.service.js';

vi.mock('../common/web-url.js', () => ({ webUrl: (path: string) => `https://web.example.com${path}` }));

const ROLE_USER = '00000000-0000-4000-8000-000000000100';
const ROLE_ADMIN = '00000000-0000-4000-8000-000000000500';
const ROLE_AUDITOR = '00000000-0000-4000-8000-000000000300';

const grant = (permission: string): Grant => ({ permission, condition: null, fields: null, role: 'admin' });
const admin = (grants: Grant[] = [grant('users:*')], level = 500): AuthUser =>
  ({ id: 'admin-1', level, isSuperAdmin: false, grants, roles: [], email: 'a@example.com', firstName: 'A', lastName: 'D', department: null, status: 'active', mfa: false }) as AuthUser;

function setup(settings: Partial<SignupSettings> = {}) {
  const db = fakeDb(UserEntity, RoleEntity, UserIdentityEntity, PasswordResetTokenEntity, EmailVerificationTokenEntity);
  const users = db.table(UserEntity);
  const now = new Date();
  users.rows.push({
    id: 'u1', email: 'new@example.com', firstName: 'New', lastName: 'Person', department: null, status: 'pending', signupSource: 'self',
    emailVerifiedAt: now, phone: '+639171234567', phoneVerifiedAt: now, rowVersion: 1, roles: [], lockedUntil: null, lastLoginAt: null,
    createdById: null, createdAt: now, updatedAt: now,
  });
  db.table(RoleEntity).rows.push(
    { id: ROLE_USER, name: 'user', level: 100, description: null, grants: [{ permission: { code: 'users:read' }, condition: { attr: 'resource.id', op: 'eq', value: { ref: 'subject.id' } }, fields: null }] },
    { id: ROLE_AUDITOR, name: 'auditor', level: 300, description: null, grants: [{ permission: { code: 'audit-trail:read' }, condition: null, fields: null }] },
    { id: ROLE_ADMIN, name: 'admin', level: 500, description: null, grants: [] },
  );
  users.onUpdate = (values, params) => {
    const row = users.rows.find((r) => r.id === params.id && r.status === params.status && r.rowVersion === params.version);
    if (row) Object.assign(row, values);
    return row ? 1 : 0;
  };
  for (const entity of [PasswordResetTokenEntity, EmailVerificationTokenEntity]) db.table(entity).onUpdate = () => 0;
  const audit = { record: vi.fn(async (_entry: unknown, _manager?: unknown) => undefined) };
  const access = { enforce: vi.fn(async (..._args: unknown[]) => ({ allowed: true })) };
  const tokens = { revokeAll: vi.fn(async (_id: string) => undefined) };
  const notifier = { send: vi.fn(async (_input: unknown) => undefined) };
  const config: SignupSettings = { enabled: true, requireApproval: true, requireEmailVerification: true, ...settings };
  const port = { signup: vi.fn(async () => config), onboardingSmsEnabled: vi.fn(async () => true) };
  const service = new UserApprovalService(
    db.dataSource,
    access as unknown as AccessControlService,
    audit as unknown as AuditService,
    tokens as unknown as SessionsService,
    notifier as unknown as NotifierPort,
    port as unknown as SettingsPort,
  );
  return { service, db, users, audit, access, tokens, notifier, port };
}

describe('UserApprovalService.approve', () => {
  it('activates the user, assigns the roles, audits and sends the onboarding email and SMS', async () => {
    const { service, users, db, audit, notifier, access } = setup();
    const result = await service.approve(admin(), 'u1', { roleIds: [ROLE_USER], department: 'sales' });
    expect(result).toMatchObject({ id: 'u1', status: 'active', department: 'sales' });
    expect(users.rows[0]).toMatchObject({ status: 'active', approvedById: 'admin-1', department: 'sales' });
    expect(db.relationCalls).toEqual([{ userId: 'u1', add: [ROLE_USER], remove: [] }]);
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'users:approve', actorId: 'admin-1', resourceType: 'users', resourceId: 'u1', details: expect.objectContaining({ roles: ['user'] }) }),
      expect.anything(),
    );
    expect(access.enforce).toHaveBeenCalledWith(expect.anything(), 'users:approve', expect.objectContaining({ id: 'u1' }), 'u1');
    const sent = notifier.send.mock.calls.map(([m]) => m as { channel: string; template: string });
    expect(sent).toEqual([
      expect.objectContaining({ channel: 'email', template: 'account-approved' }),
      expect.objectContaining({ channel: 'sms', template: 'account-approved' }),
    ]);
  });

  it('sends no SMS when the phone is unverified or onboarding SMS is off', async () => {
    const first = setup();
    first.users.rows[0]!.phoneVerifiedAt = null;
    await first.service.approve(admin(), 'u1', { roleIds: [ROLE_USER] });
    expect(first.notifier.send).toHaveBeenCalledTimes(1);

    const second = setup();
    second.port.onboardingSmsEnabled.mockResolvedValue(false);
    await second.service.approve(admin(), 'u1', { roleIds: [ROLE_USER] });
    expect(second.notifier.send).toHaveBeenCalledTimes(1);
  });

  it('needs a verified email, unless verification is switched off', async () => {
    const strict = setup();
    strict.users.rows[0]!.emailVerifiedAt = null;
    const error = await strict.service.approve(admin(), 'u1', { roleIds: [ROLE_USER] }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConflictException);
    expect((error as ConflictException).getResponse()).toMatchObject({ errorCode: 'email_not_verified' });
    expect(strict.users.rows[0]!.status).toBe('pending');

    const relaxed = setup({ requireEmailVerification: false });
    relaxed.users.rows[0]!.emailVerifiedAt = null;
    await expect(relaxed.service.approve(admin(), 'u1', { roleIds: [ROLE_USER] })).resolves.toMatchObject({ status: 'active' });
  });

  it('blocks privilege escalation: roles at or above the actor level, and roles with grants the actor lacks', async () => {
    const { service, users } = setup();
    await expect(service.approve(admin(), 'u1', { roleIds: [ROLE_ADMIN] })).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.approve(admin([grant('users:*')]), 'u1', { roleIds: [ROLE_AUDITOR] })).rejects.toThrow(/audit-trail:read/);
    await expect(service.approve(admin([grant('users:*'), grant('audit-trail:read')]), 'u1', { roleIds: [ROLE_AUDITOR] })).resolves.toBeDefined();
    expect(users.rows[0]!.status).toBe('active');
  });

  it('answers 404 for unknown users and roles, 403 for yourself, 409 for users that are not pending', async () => {
    const { service, users } = setup();
    await expect(service.approve(admin(), 'missing', { roleIds: [ROLE_USER] })).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.approve(admin(), 'u1', { roleIds: ['00000000-0000-4000-8000-0000000000aa'] })).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.approve({ ...admin(), id: 'u1' }, 'u1', { roleIds: [ROLE_USER] })).rejects.toBeInstanceOf(ForbiddenException);
    users.rows[0]!.status = 'active';
    await expect(service.approve(admin(), 'u1', { roleIds: [ROLE_USER] })).rejects.toBeInstanceOf(ConflictException);
  });

  it('cannot approve twice, even when two requests race', async () => {
    const { service, users } = setup();
    await service.approve(admin(), 'u1', { roleIds: [ROLE_USER] });
    await expect(service.approve(admin(), 'u1', { roleIds: [ROLE_USER] })).rejects.toBeInstanceOf(ConflictException);

    const raced = setup();
    raced.users.rows[0]!.rowVersion = 2;
    raced.users.findOne.mockResolvedValueOnce({ ...raced.users.rows[0]!, rowVersion: 1 });
    await expect(raced.service.approve(admin(), 'u1', { roleIds: [ROLE_USER] })).rejects.toBeInstanceOf(ConflictException);
    expect(users.rows).toHaveLength(1);
  });

  it('applies the access policy and stops when it denies', async () => {
    const { service, access, users } = setup();
    access.enforce.mockRejectedValue(new ForbiddenException('policy'));
    await expect(service.approve(admin(), 'u1', { roleIds: [ROLE_USER] })).rejects.toThrow('policy');
    expect(users.rows[0]!.status).toBe('pending');
  });
});

describe('UserApprovalService.reject', () => {
  it('soft-deletes the user, frees the email and identities, audits and emails the original address', async () => {
    const { service, users, db, audit, notifier, tokens } = setup();
    db.table(UserIdentityEntity).rows.push({ id: 'i1', userId: 'u1' });
    await service.reject(admin(), 'u1', 'Not a customer');
    expect(users.rows[0]).toMatchObject({ email: 'deleted+u1@deleted.invalid', status: 'suspended', phone: null });
    expect(users.rows[0]!.deletedAt).toBeInstanceOf(Date);
    expect(db.table(UserIdentityEntity).rows).toHaveLength(0);
    expect(tokens.revokeAll).toHaveBeenCalledWith('u1', 'suspended');
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'users:reject', actorId: 'admin-1', resourceType: 'users', resourceId: 'u1', details: { email: 'new@example.com', reason: 'Not a customer' } }),
      expect.anything(),
    );
    expect(notifier.send).toHaveBeenCalledWith(expect.objectContaining({ to: 'new@example.com', template: 'account-rejected', data: expect.objectContaining({ reason: 'Not a customer' }) }));
  });

  it('only rejects pending users and never yourself', async () => {
    const { service, users } = setup();
    await expect(service.reject({ ...admin(), id: 'u1' }, 'u1')).rejects.toBeInstanceOf(ForbiddenException);
    users.rows[0]!.status = 'active';
    await expect(service.reject(admin(), 'u1')).rejects.toBeInstanceOf(ConflictException);
  });
});
