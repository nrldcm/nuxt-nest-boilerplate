import { BadRequestException, ConflictException, UnauthorizedException } from '@nestjs/common';
import type { SessionsService } from './sessions/sessions.service.js';
import { AuthenticationError, PasswordHasher, type MfaService, type TokenService } from '@nestjs/authentication';
import type { DataSource } from 'typeorm';
import type { AuditService } from '../audit/audit.service.js';
import type { NotificationsService } from '../notifications/notifications.service.js';
import type { MaintenanceService } from '../settings/maintenance.service.js';
import { UserEntity } from '../users/entities/user.entity.js';
import type { AuthUserLoader, LoadedUser } from './auth-user.loader.js';
import type { AuthUser } from './auth-user.js';
import { AuthService } from './auth.service.js';
import type { LockoutService } from './lockout.service.js';
import type { LoginPipeline } from './login-pipeline.service.js';

vi.mock('../common/web-url.js', () => ({ webUrl: (path: string) => `https://web.test${path}` }));

interface Execution {
  set: Record<string, unknown>;
  wheres: string[];
  params: Record<string, unknown>;
  callListeners?: boolean;
  updateEntity?: boolean;
}

class FakeQueryBuilder {
  readonly execution: Execution = { set: {}, wheres: [], params: {} };
  constructor(private readonly users: FakeUsers) {}
  addSelect() {
    return this;
  }
  update() {
    return this;
  }
  escape(name: string) {
    return `"${name}"`;
  }
  set(values: Record<string, unknown>) {
    this.execution.set = values;
    return this;
  }
  where(sql: string, params: Record<string, unknown> = {}) {
    this.execution.wheres.push(sql);
    Object.assign(this.execution.params, params);
    return this;
  }
  andWhere(sql: string, params: Record<string, unknown> = {}) {
    return this.where(sql, params);
  }
  callListeners(value: boolean) {
    this.execution.callListeners = value;
    return this;
  }
  updateEntity(value: boolean) {
    this.execution.updateEntity = value;
    return this;
  }
  async getOne() {
    this.users.lookups.push(this.execution.params);
    return this.users.row;
  }
  async getOneOrFail() {
    if (!this.users.row) throw new Error('EntityNotFound');
    return this.getOne();
  }
  async execute() {
    this.users.executions.push(this.execution);
    return { affected: 'lockedUntil' in this.execution.set ? this.users.lockAffected : 1 };
  }
}

class FakeUsers {
  row: Partial<UserEntity> | null = null;
  lockAffected = 0;
  lookups: Record<string, unknown>[] = [];
  executions: Execution[] = [];
  update = vi.fn(async (_criteria: unknown, _changes: Partial<UserEntity>) => ({ affected: 1 }));
  createQueryBuilder() {
    return new FakeQueryBuilder(this);
  }
}

const TOKENS = { accessToken: 'access', expiresIn: 900, refreshToken: 'refresh' };

function setup() {
  const users = new FakeUsers();
  const dataSource = {
    getRepository: vi.fn((entity: unknown) => {
      if (entity !== UserEntity) throw new Error('unexpected repository');
      return users;
    }),
  };
  const hasher = {
    verify: vi.fn(async (password: string, hash: string | null | undefined) => hash === `hash:${password}`),
    needsRehash: vi.fn(() => false),
    hash: vi.fn(async (password: string) => `hash:${password}`),
  };
  const tokens = {
    issue: vi.fn(async () => TOKENS),
    refresh: vi.fn(async () => TOKENS),
    revoke: vi.fn(async () => true),
    revokeAll: vi.fn(async (_id: string) => undefined),
  };
  const mfa = {
    isEnrolled: vi.fn(async () => false),
    remainingRecoveryCodes: vi.fn(async () => 7),
    enroll: vi.fn(async () => ({ secret: 'S', otpauthUrl: 'otpauth://totp/x' })),
    confirm: vi.fn(async () => true),
    generateRecoveryCodes: vi.fn(async () => ['code-1', 'code-2']),
    disable: vi.fn(async () => undefined),
  };
  const loader = { load: vi.fn(async (): Promise<LoadedUser | null> => null) };
  const audit = { record: vi.fn(async (_entry: unknown, _manager?: unknown) => undefined) };
  const lockout = { recordFailure: vi.fn(async (_id: string, _now?: Date) => undefined) };
  const pipeline = { complete: vi.fn(async (_user: unknown, _device: unknown, _factor: string) => ({ tokenType: 'Bearer' as const, ...TOKENS })) };
  const maintenance = { assertUserAllowed: vi.fn(async (_roles: string[]) => undefined) };
  const notifications = { send: vi.fn(async (_message: unknown) => undefined) };
  const record = { familyId: 'fam', userId: 'u1', claims: { sid: 'sid-1' } };
  const sessions = {
    recordOf: vi.fn(async (_token: string) => record as unknown),
    assertRefreshable: vi.fn(async (_record: unknown) => undefined),
    refreshed: vi.fn(async (_record: unknown) => undefined),
    endRecord: vi.fn(async (_record: unknown, _reason: string) => undefined),
    revokeAll: vi.fn(async (_id: string, _reason: string) => undefined),
  };
  const service = new AuthService(
    dataSource as unknown as DataSource,
    hasher as unknown as PasswordHasher,
    tokens as unknown as TokenService,
    mfa as unknown as MfaService,
    loader as unknown as AuthUserLoader,
    audit as unknown as AuditService,
    lockout as unknown as LockoutService,
    pipeline as unknown as LoginPipeline,
    maintenance as unknown as MaintenanceService,
    notifications as unknown as NotificationsService,
    sessions as unknown as SessionsService,
  );
  return { service, users, hasher, tokens, sessions, record, mfa, loader, audit, lockout, pipeline, maintenance, notifications };
}

const PASSWORD = 'Correct-Horse-9';

const storedUser = (overrides: Partial<UserEntity> = {}): Partial<UserEntity> => ({
  id: 'u1',
  email: 'ana@example.com',
  passwordHash: `hash:${PASSWORD}`,
  status: 'active',
  failedLoginCount: 0,
  lockedUntil: null,
  ...overrides,
});

const authUser = (overrides: Partial<AuthUser> = {}): AuthUser => ({
  id: 'u1',
  email: 'ana@example.com',
  firstName: 'Ana',
  lastName: 'Reyes',
  department: null,
  status: 'active',
  roles: [],
  level: 100,
  isSuperAdmin: false,
  grants: [],
  mfa: false,
  ...overrides,
});

async function refusal(promise: Promise<unknown>) {
  const error = await promise.then(
    () => {
      throw new Error('expected a refusal');
    },
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(UnauthorizedException);
  expect((error as UnauthorizedException).message).toBe('Invalid email or password');
}

const DEVICE = { deviceId: 'dev-1', ip: '10.0.0.1', userAgent: 'vitest' };

describe('AuthService.login', () => {
  it('hands a verified password to the login pipeline', async () => {
    const { service, users, pipeline } = setup();
    users.row = storedUser();
    const result = await service.login({ email: 'ana@example.com', password: PASSWORD }, DEVICE);
    expect(result).toEqual({ tokenType: 'Bearer', ...TOKENS });
    expect(users.lookups).toEqual([{ email: 'ana@example.com' }]);
    expect(pipeline.complete).toHaveBeenCalledWith(users.row, DEVICE, 'password');
  });

  it('propagates the mfa_required answer of the pipeline', async () => {
    const { service, users, pipeline } = setup();
    users.row = storedUser({ failedLoginCount: 2 });
    const required = new AuthenticationError('MFA required', { code: 'mfa_required' });
    pipeline.complete.mockRejectedValueOnce(required);
    await expect(service.login({ email: 'ana@example.com', password: PASSWORD }, DEVICE)).rejects.toBe(required);
    expect(users.update).not.toHaveBeenCalled();
  });

  it('rehashes passwords stored with outdated parameters', async () => {
    const { service, users, hasher } = setup();
    users.row = storedUser();
    hasher.needsRehash.mockReturnValueOnce(true);
    await service.login({ email: 'ana@example.com', password: PASSWORD }, DEVICE);
    expect(hasher.hash).toHaveBeenCalledWith(PASSWORD);
    expect(users.update.mock.calls[0]![1]).toMatchObject({ passwordHash: `hash:${PASSWORD}` });
  });

  it('still verifies a password for unknown emails and refuses generically', async () => {
    const { service, hasher, pipeline, lockout, audit } = setup();
    await refusal(service.login({ email: 'nobody@example.com', password: PASSWORD }, DEVICE));
    expect(hasher.verify).toHaveBeenCalledWith(PASSWORD, undefined);
    expect(pipeline.complete).not.toHaveBeenCalled();
    expect(lockout.recordFailure).not.toHaveBeenCalled();
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'auth:login', outcome: 'denied', actorId: null, details: { email: 'nobody@example.com', reason: 'unknown-email' } }),
    );
  });

  it('counts a failed attempt for a wrong password', async () => {
    const { service, users, pipeline, lockout, audit } = setup();
    users.row = storedUser();
    await refusal(service.login({ email: 'ana@example.com', password: 'Wrong-Password-1' }, DEVICE));
    expect(pipeline.complete).not.toHaveBeenCalled();
    expect(lockout.recordFailure).toHaveBeenCalledWith('u1', expect.any(Date));
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'denied', details: { email: 'ana@example.com', reason: 'wrong-password' } }));
  });

  it('refuses an account without a password (social only) like a wrong password', async () => {
    const { service, users, pipeline } = setup();
    users.row = storedUser({ passwordHash: null });
    await refusal(service.login({ email: 'ana@example.com', password: PASSWORD }, DEVICE));
    expect(pipeline.complete).not.toHaveBeenCalled();
  });

  it('refuses a locked account even with the right password, without counting', async () => {
    const { service, users, pipeline, lockout, audit } = setup();
    users.row = storedUser({ lockedUntil: new Date(Date.now() + 60_000), failedLoginCount: 5 });
    await refusal(service.login({ email: 'ana@example.com', password: PASSWORD }, DEVICE));
    expect(pipeline.complete).not.toHaveBeenCalled();
    expect(lockout.recordFailure).not.toHaveBeenCalled();
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ details: expect.objectContaining({ reason: 'locked' }) }));
  });

  it('lets the user in once the lock has expired', async () => {
    const { service, users } = setup();
    users.row = storedUser({ lockedUntil: new Date(Date.now() - 1000), failedLoginCount: 5 });
    await expect(service.login({ email: 'ana@example.com', password: PASSWORD }, DEVICE)).resolves.toMatchObject({ tokenType: 'Bearer' });
  });

  it.each(['suspended', 'pending'] as const)('refuses %s accounts with the same message', async (status) => {
    const { service, users, pipeline, audit } = setup();
    users.row = storedUser({ status });
    await refusal(service.login({ email: 'ana@example.com', password: PASSWORD }, DEVICE));
    expect(pipeline.complete).not.toHaveBeenCalled();
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ details: expect.objectContaining({ reason: `status-${status}` }) }));
  });
});

describe('AuthService.refresh', () => {
  it('rotates the token and re-checks the user', async () => {
    const { service, tokens, loader } = setup();
    loader.load.mockResolvedValueOnce({ user: authUser(), sessionsValidAfter: null });
    await expect(service.refresh('old')).resolves.toEqual({ tokenType: 'Bearer', ...TOKENS });
    const [token, options] = tokens.refresh.mock.calls[0] as unknown as [string, { claims: (c: object, id: string) => Promise<object> }];
    expect(token).toBe('old');
    const before = Date.now();
    const mapped = (await options.claims({ amr: ['pwd'], iat_ms: 1 }, 'u1')) as { amr: string[]; iat_ms: number };
    expect(mapped.amr).toEqual(['pwd']);
    expect(mapped.iat_ms).toBeGreaterThanOrEqual(before);
    expect(loader.load).toHaveBeenCalledWith('u1');
  });

  it.each([
    ['deleted', null],
    ['suspended', { user: authUser({ status: 'suspended' }), sessionsValidAfter: null }],
    ['pending', { user: authUser({ status: 'pending' }), sessionsValidAfter: null }],
  ])('refuses to refresh for a %s user', async (_, loaded) => {
    const { service, tokens, loader } = setup();
    await service.refresh('old');
    const options = (tokens.refresh.mock.calls[0] as unknown as [string, { claims: (c: object, id: string) => Promise<object> }])[1];
    loader.load.mockResolvedValueOnce(loaded as LoadedUser | null);
    await expect(options.claims({}, 'u1')).rejects.toBeInstanceOf(AuthenticationError);
  });
});

describe('AuthService sessions', () => {
  it('logout revokes the refresh token family and ends its session', async () => {
    const { service, tokens, sessions, record } = setup();
    await service.logout('refresh');
    expect(tokens.revoke).toHaveBeenCalledWith('refresh');
    expect(sessions.endRecord).toHaveBeenCalledWith(record, 'logout');
  });

  it('logout of an unknown token ends no session', async () => {
    const { service, sessions } = setup();
    sessions.recordOf.mockResolvedValueOnce(undefined);
    await service.logout('refresh');
    expect(sessions.endRecord).not.toHaveBeenCalled();
  });

  it('refuses to refresh an ended session before the token is spent', async () => {
    const { service, tokens, sessions } = setup();
    sessions.assertRefreshable.mockRejectedValueOnce(new AuthenticationError('Invalid refresh token'));
    await expect(service.refresh('refresh')).rejects.toBeInstanceOf(AuthenticationError);
    expect(tokens.refresh).not.toHaveBeenCalled();
  });

  it('records a refresh on its session', async () => {
    const { service, sessions, record } = setup();
    await service.refresh('refresh');
    expect(sessions.refreshed).toHaveBeenCalledWith(record);
  });

  it('logoutEverywhere invalidates access tokens and refresh tokens', async () => {
    const { service, users, sessions, audit } = setup();
    await service.logoutEverywhere(authUser());
    const [criteria, changes] = users.update.mock.calls[0]!;
    expect(criteria).toEqual({ id: 'u1' });
    expect(changes.sessionsValidAfter).toBeInstanceOf(Date);
    expect(sessions.revokeAll).toHaveBeenCalledWith('u1', 'logout');
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'auth:logout-all', outcome: 'success' }));
  });
});

describe('AuthService.changePassword', () => {
  it('stores the new hash and ends every session', async () => {
    const { service, users, sessions, audit } = setup();
    users.row = storedUser();
    await service.changePassword(authUser(), PASSWORD, 'Brand-New-Secret-7');
    expect(users.lookups).toEqual([{ id: 'u1' }]);
    const changes = users.update.mock.calls[0]![1];
    expect(changes.passwordHash).toBe('hash:Brand-New-Secret-7');
    expect(changes.passwordChangedAt).toBeInstanceOf(Date);
    expect(changes.sessionsValidAfter).toBe(changes.passwordChangedAt);
    expect(sessions.revokeAll).toHaveBeenCalledWith('u1', 'password_changed');
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'auth:change-password', outcome: 'success' }));
  });

  it('rejects a wrong current password', async () => {
    const { service, users, sessions, audit } = setup();
    users.row = storedUser();
    await expect(service.changePassword(authUser(), 'Not-The-Password-1', 'Brand-New-Secret-7')).rejects.toBeInstanceOf(BadRequestException);
    expect(users.update).not.toHaveBeenCalled();
    expect(sessions.revokeAll).not.toHaveBeenCalled();
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'auth:change-password', outcome: 'denied' }));
  });

  it.each(['My-REYES-Pass-1', 'anabel-Pass-2026!'])('rejects a new password containing the name: %s', async (newPassword) => {
    const { service, users } = setup();
    users.row = storedUser();
    const user = authUser({ firstName: 'Anabel', lastName: 'Reyes' });
    await expect(service.changePassword(user, PASSWORD, newPassword)).rejects.toBeInstanceOf(ConflictException);
    expect(users.update).not.toHaveBeenCalled();
  });

  it('ignores identity parts shorter than four characters', async () => {
    const { service, users } = setup();
    users.row = storedUser();
    await expect(service.changePassword(authUser({ email: 'ana@example.com' }), PASSWORD, 'Ana@example-2026')).resolves.toBeUndefined();
  });

  it('rejects a new password containing the email local part', async () => {
    const { service, users } = setup();
    users.row = storedUser();
    await expect(service.changePassword(authUser({ email: 'jsmith@example.com' }), PASSWORD, 'Hello-JSmith-99')).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(users.update).not.toHaveBeenCalled();
  });
});

describe('AuthService profile and MFA', () => {
  it('me reports MFA enrolment and verification', async () => {
    const { service, mfa, users } = setup();
    users.row = storedUser({ emailVerifiedAt: new Date(), phone: '+639171234567' });
    mfa.isEnrolled.mockResolvedValueOnce(true);
    const user = authUser({ mfa: true, grants: [{ permission: 'users:read', condition: null, fields: null, role: 'user' }] });
    await expect(service.me(user)).resolves.toEqual({
      id: 'u1',
      email: 'ana@example.com',
      emailVerified: true,
      phone: '+63•••••4567',
      firstName: 'Ana',
      lastName: 'Reyes',
      department: null,
      status: 'active',
      roles: [],
      level: 100,
      isSuperAdmin: false,
      mfaEnabled: true,
      mfaVerified: true,
      grants: user.grants,
    });
  });

  it('me reports an unverified email and no phone', async () => {
    const { service, users } = setup();
    users.row = storedUser({ emailVerifiedAt: null, phone: null });
    await expect(service.me(authUser())).resolves.toMatchObject({ emailVerified: false, phone: null });
  });

  it('mfaStatus counts recovery codes only when enrolled', async () => {
    const { service, mfa } = setup();
    await expect(service.mfaStatus(authUser())).resolves.toEqual({ enabled: false, recoveryCodesRemaining: 0 });
    expect(mfa.remainingRecoveryCodes).not.toHaveBeenCalled();
    mfa.isEnrolled.mockResolvedValueOnce(true);
    await expect(service.mfaStatus(authUser())).resolves.toEqual({ enabled: true, recoveryCodesRemaining: 7 });
  });

  it('enrollMfa returns the enrolment and audits it', async () => {
    const { service, mfa, audit } = setup();
    await expect(service.enrollMfa(authUser())).resolves.toEqual({ secret: 'S', otpauthUrl: 'otpauth://totp/x' });
    expect(mfa.enroll).toHaveBeenCalledWith('u1', 'ana@example.com');
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'auth:mfa-enroll' }));
  });

  it('confirmMfa returns recovery codes for a valid code', async () => {
    const { service, mfa, audit } = setup();
    await expect(service.confirmMfa(authUser(), '123456')).resolves.toEqual({ recoveryCodes: ['code-1', 'code-2'] });
    expect(mfa.confirm).toHaveBeenCalledWith('u1', '123456');
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'auth:mfa-enable' }));
  });

  it('confirmMfa rejects an invalid code without generating recovery codes', async () => {
    const { service, mfa, audit } = setup();
    mfa.confirm.mockResolvedValueOnce(false);
    await expect(service.confirmMfa(authUser(), '000000')).rejects.toBeInstanceOf(BadRequestException);
    expect(mfa.generateRecoveryCodes).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('regenerates recovery codes', async () => {
    const { service, audit } = setup();
    await expect(service.regenerateRecoveryCodes(authUser())).resolves.toEqual({ recoveryCodes: ['code-1', 'code-2'] });
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'auth:mfa-recovery-codes' }));
  });

  it('disables MFA', async () => {
    const { service, mfa, audit } = setup();
    await service.disableMfa(authUser());
    expect(mfa.disable).toHaveBeenCalledWith('u1');
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'auth:mfa-disable' }));
  });
});

describe('PasswordHasher (library behaviour the login flow relies on)', () => {
  const hasher = new PasswordHasher({ logN: 10 });

  it('verifies a hash and rejects a wrong password', async () => {
    const hash = await hasher.hash(PASSWORD);
    await expect(hasher.verify(PASSWORD, hash)).resolves.toBe(true);
    await expect(hasher.verify('wrong', hash)).resolves.toBe(false);
  });

  it('returns false for a missing hash instead of throwing', async () => {
    await expect(hasher.verify(PASSWORD, undefined)).resolves.toBe(false);
    await expect(hasher.verify(PASSWORD, null)).resolves.toBe(false);
  });

  it('flags hashes made with weaker parameters for rehashing', async () => {
    const weak = await new PasswordHasher({ logN: 10 }).hash(PASSWORD);
    expect(new PasswordHasher({ logN: 11 }).needsRehash(weak)).toBe(true);
    expect(hasher.needsRehash(weak)).toBe(false);
  });
});
