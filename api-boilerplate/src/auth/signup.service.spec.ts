import { BadRequestException, ForbiddenException } from '@nestjs/common';
import type { PasswordHasher } from '@nestjs/authentication';
import type { AuditService } from '../audit/audit.service.js';
import { RoleEntity } from '../roles/entities/role.entity.js';
import { UserEntity } from '../users/entities/user.entity.js';
import { fakeDb } from './identity-test-support.js';
import type { EmailVerificationPort, NotifierPort, SettingsPort, SignupSettings } from './identity-ports.js';
import { UserIdentityEntity } from './oauth/entities/oauth.entities.js';
import { RateLimitedException } from './rate-limited.exception.js';
import type { RoleCatalog } from './role-catalog.service.js';
import { SignupService } from './signup.service.js';

vi.mock('../common/web-url.js', () => ({ webUrl: (path: string) => `https://web.example.com${path}` }));

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const INPUT = { email: 'new@example.com', password: 'Str0ng!Passw0rd-xyz', firstName: 'New', lastName: 'Person' };

function setup(settings: Partial<SignupSettings> = {}) {
  const db = fakeDb(UserEntity, RoleEntity, UserIdentityEntity);
  const users = db.table(UserEntity);
  db.table(RoleEntity).rows.push({ id: 'role-user', name: 'user' });
  const audit = { record: vi.fn(async (_entry: unknown, _manager?: unknown) => undefined) };
  const hasher = { hash: vi.fn(async (p: string) => `hashed:${p}`) };
  const notifier = { send: vi.fn(async (_input: unknown) => undefined) };
  const verification = { send: vi.fn(async (_input: unknown) => undefined) };
  const config: SignupSettings = { enabled: true, requireApproval: true, requireEmailVerification: true, ...settings };
  const port = { signup: vi.fn(async () => config), onboardingSmsEnabled: vi.fn(async () => true) };
  const catalog = {
    roles: vi.fn(async () => new Map([['admin-role', { id: 'admin-role', grants: [{ permission: 'users:*', condition: null }] }]])),
  };
  users.onSelect = () => [{ id: 'admin-1', email: 'admin@example.com', firstName: 'Ada' }];
  const service = new SignupService(
    db.dataSource,
    audit as unknown as AuditService,
    hasher as unknown as PasswordHasher,
    notifier as unknown as NotifierPort,
    verification as unknown as EmailVerificationPort,
    port as unknown as SettingsPort,
    catalog as unknown as RoleCatalog,
  );
  return { service, db, users, audit, hasher, notifier, verification, port };
}

describe('SignupService.signUp', () => {
  it('creates a pending user with no roles and sends the verification email', async () => {
    const { service, users, db, verification, notifier } = setup();
    await service.signUp({ ...INPUT, phone: '+639171234567' }, '1.1.1.1');
    await flush();
    expect(users.rows).toHaveLength(1);
    expect(users.rows[0]).toMatchObject({
      email: 'new@example.com',
      status: 'pending',
      signupSource: 'self',
      emailVerifiedAt: null,
      phone: '+639171234567',
      phoneVerifiedAt: null,
      passwordHash: `hashed:${INPUT.password}`,
    });
    expect(db.relationCalls).toEqual([]);
    expect(verification.send).toHaveBeenCalledWith(expect.objectContaining({ email: 'new@example.com' }));
    expect(notifier.send).not.toHaveBeenCalled();
  });

  it('sends the owner a notice for an existing email and creates nothing, after the same password hashing', async () => {
    const { service, users, hasher, notifier, verification } = setup();
    users.rows.push({ id: 'u0', email: 'new@example.com', status: 'active' });
    await expect(service.signUp(INPUT, '1.1.1.1')).resolves.toBeUndefined();
    await flush();
    expect(users.rows).toHaveLength(1);
    expect(hasher.hash).toHaveBeenCalledTimes(1);
    expect(verification.send).not.toHaveBeenCalled();
    expect(notifier.send).toHaveBeenCalledWith(expect.objectContaining({ template: 'signup-duplicate', to: 'new@example.com' }));
  });

  it('treats an existing pending sign-up as a duplicate too', async () => {
    const { service, users, notifier } = setup();
    users.rows.push({ id: 'u0', email: 'new@example.com', status: 'pending' });
    await service.signUp(INPUT, '1.1.1.1');
    await flush();
    expect(notifier.send).toHaveBeenCalledWith(expect.objectContaining({ template: 'signup-duplicate' }));
  });

  it('is refused with signup_disabled when sign-up is switched off', async () => {
    const { service, users } = setup({ enabled: false });
    const error = await service.signUp(INPUT, '1.1.1.1').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ForbiddenException);
    expect((error as ForbiddenException).getResponse()).toMatchObject({ errorCode: 'signup_disabled' });
    expect(users.rows).toHaveLength(0);
  });

  it('does not store a phone number that another user already has', async () => {
    const { service, users } = setup();
    users.rows.push({ id: 'u0', email: 'old@example.com', phone: '+639171234567', status: 'active' });
    await service.signUp({ ...INPUT, phone: '+639171234567' }, '1.1.1.1');
    expect(users.rows[1]).toMatchObject({ email: 'new@example.com', phone: null });
  });

  it('rejects a password containing the name, before touching anything', async () => {
    const { service, users, hasher } = setup();
    await expect(service.signUp({ ...INPUT, password: 'Person-Passw0rd!xyz' }, '1.1.1.1')).rejects.toBeInstanceOf(BadRequestException);
    expect(hasher.hash).not.toHaveBeenCalled();
    expect(users.rows).toHaveLength(0);
  });

  it('limits sign-ups per IP', async () => {
    const { service } = setup();
    for (let i = 0; i < 10; i++) await service.signUp({ ...INPUT, email: `u${i}@example.com` }, '5.5.5.5');
    await expect(service.signUp({ ...INPUT, email: 'x@example.com' }, '5.5.5.5')).rejects.toBeInstanceOf(RateLimitedException);
  });

  it('notifies approvers at once when email verification is not required', async () => {
    const { service, notifier, verification } = setup({ requireEmailVerification: false });
    await service.signUp(INPUT, '1.1.1.1');
    await flush();
    expect(verification.send).not.toHaveBeenCalled();
    expect(notifier.send).toHaveBeenCalledWith(expect.objectContaining({ template: 'signup-received-admin', to: 'admin@example.com' }));
  });

  it('activates with the default role when neither verification nor approval is required', async () => {
    const { service, users, db } = setup({ requireEmailVerification: false, requireApproval: false });
    await service.signUp(INPUT, '1.1.1.1');
    expect(users.rows[0]).toMatchObject({ status: 'active' });
    expect(db.relationCalls).toEqual([{ userId: users.rows[0]!.id, add: ['role-user'], remove: [] }]);
  });
});

describe('SignupService.onEmailVerified', () => {
  it('tells the approvers when a pending sign-up verifies its email', async () => {
    const { service, users, notifier } = setup();
    users.rows.push({ id: 'u1', email: 'new@example.com', firstName: 'New', status: 'pending', signupSource: 'self' });
    await service.onEmailVerified('u1');
    expect(notifier.send).toHaveBeenCalledWith(
      expect.objectContaining({ template: 'signup-received-admin', to: 'admin@example.com', data: expect.objectContaining({ applicantEmail: 'new@example.com' }) }),
    );
  });

  it('ignores active and admin-created users', async () => {
    const { service, users, notifier } = setup();
    users.rows.push({ id: 'a', status: 'active', signupSource: 'self' }, { id: 'b', status: 'pending', signupSource: 'admin' });
    await service.onEmailVerified('a');
    await service.onEmailVerified('b');
    await service.onEmailVerified('missing');
    expect(notifier.send).not.toHaveBeenCalled();
  });
});

describe('SignupService.createSocialUser', () => {
  it('creates a pending, password-less user and links the identity', async () => {
    const { service, users, db, notifier, verification } = setup();
    await service.createSocialUser('google', { subject: 'g-1', email: 'soc@example.com', emailVerified: true, firstName: 'Soc', lastName: 'Ial' });
    await flush();
    expect(users.rows[0]).toMatchObject({ email: 'soc@example.com', status: 'pending', signupSource: 'social', passwordHash: null });
    expect(users.rows[0]!.emailVerifiedAt).toBeInstanceOf(Date);
    expect(db.table(UserIdentityEntity).rows[0]).toMatchObject({ provider: 'google', subject: 'g-1', userId: users.rows[0]!.id });
    expect(notifier.send).toHaveBeenCalledWith(expect.objectContaining({ template: 'signup-received-admin' }));
    expect(verification.send).not.toHaveBeenCalled();
  });

  it('leaves the email unverified and asks for verification when the provider did not verify it', async () => {
    const { service, users, verification, notifier } = setup();
    await service.createSocialUser('facebook', { subject: 'f-1', email: 'soc@example.com', emailVerified: false, firstName: null, lastName: null });
    await flush();
    expect(users.rows[0]).toMatchObject({ emailVerifiedAt: null, firstName: 'soc', lastName: '-' });
    expect(verification.send).toHaveBeenCalled();
    expect(notifier.send).not.toHaveBeenCalled();
  });
});
