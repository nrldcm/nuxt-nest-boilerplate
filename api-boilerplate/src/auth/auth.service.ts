import { BadRequestException, ConflictException, Injectable, UnauthorizedException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { AuthenticationError, MfaService, PasswordHasher, TokenService } from '@nestjs/authentication';
import type { DataSource } from 'typeorm';
import { AuditService } from '../audit/audit.service.js';
import { passwordContainsIdentity } from '../common/validation.js';
import { webUrl } from '../common/web-url.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { maskPhone } from '../notifications/phone.js';
import { MaintenanceService } from '../settings/maintenance.service.js';
import { UserEntity } from '../users/entities/user.entity.js';
import { AuthUserLoader } from './auth-user.loader.js';
import { ISSUED_AT_MS_CLAIM } from './jwt-auth.provider.js';
import type { AuthUser } from './auth-user.js';
import type { LoginInput } from './auth.schemas.js';
import type { DeviceInfo } from './identity-ports.js';
import { LockoutService } from './lockout.service.js';
import { LoginPipeline } from './login-pipeline.service.js';
import { SessionsService } from './sessions/sessions.service.js';

const INVALID_CREDENTIALS = 'Invalid email or password';

@Injectable()
export class AuthService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly passwordHasher: PasswordHasher,
    private readonly tokens: TokenService,
    private readonly mfa: MfaService,
    private readonly loader: AuthUserLoader,
    private readonly audit: AuditService,
    private readonly lockout: LockoutService,
    private readonly pipeline: LoginPipeline,
    private readonly maintenance: MaintenanceService,
    private readonly notifications: NotificationsService,
    private readonly sessions: SessionsService,
  ) {}

  private get users() {
    return this.dataSource.getRepository(UserEntity);
  }

  /**
   * The password is always verified, against a dummy hash for unknown emails, so the
   * response time does not reveal which accounts exist. Every refusal looks the same.
   */
  async login(input: LoginInput, device: DeviceInfo) {
    const user = await this.users
      .createQueryBuilder('u')
      .addSelect('u.passwordHash')
      .where('u.email = :email', { email: input.email })
      .getOne();
    const valid = await this.passwordHasher.verify(input.password, user?.passwordHash);
    const now = new Date();

    const refuse = async (reason: string): Promise<never> => {
      await this.audit.record({
        action: 'auth:login',
        outcome: 'denied',
        actorId: user?.id ?? null,
        resourceType: 'users',
        resourceId: user?.id ?? null,
        details: { email: input.email, reason },
      });
      throw new UnauthorizedException(INVALID_CREDENTIALS);
    };

    if (!user) return refuse('unknown-email');
    if (user.lockedUntil && user.lockedUntil > now) return refuse('locked');
    if (!valid) {
      await this.lockout.recordFailure(user.id, now);
      return refuse('wrong-password');
    }
    if (user.status !== 'active') return refuse(`status-${user.status}`);

    if (user.passwordHash && this.passwordHasher.needsRehash(user.passwordHash)) {
      await this.users.update({ id: user.id }, { passwordHash: await this.passwordHasher.hash(input.password) });
    }
    return this.pipeline.complete(user, device, 'password');
  }

  async refresh(refreshToken: string) {
    const record = await this.sessions.recordOf(refreshToken);
    if (record) await this.sessions.assertRefreshable(record);
    const pair = await this.tokens.refresh(refreshToken, {
      claims: async (current, userId) => {
        const loaded = await this.loader.load(userId);
        if (!loaded || loaded.user.status !== 'active') throw new AuthenticationError('Invalid refresh token');
        await this.maintenance.assertUserAllowed(loaded.user.roles.map((r) => r.name));
        return { ...current, [ISSUED_AT_MS_CLAIM]: Date.now() };
      },
    });
    if (record) await this.sessions.refreshed(record);
    return { tokenType: 'Bearer' as const, ...pair };
  }

  async logout(refreshToken: string): Promise<void> {
    const record = await this.sessions.recordOf(refreshToken);
    await this.tokens.revoke(refreshToken);
    if (record) await this.sessions.endRecord(record, 'logout');
  }

  async logoutEverywhere(user: AuthUser): Promise<void> {
    await this.users.update({ id: user.id }, { sessionsValidAfter: new Date() });
    await this.sessions.revokeAll(user.id, 'logout');
    await this.audit.record({ action: 'auth:logout-all', outcome: 'success', actorId: user.id, resourceType: 'users', resourceId: user.id });
  }

  async changePassword(user: AuthUser, currentPassword: string, newPassword: string): Promise<void> {
    const row = await this.users
      .createQueryBuilder('u')
      .addSelect('u.passwordHash')
      .where('u.id = :id', { id: user.id })
      .getOneOrFail();
    if (!(await this.passwordHasher.verify(currentPassword, row.passwordHash))) {
      await this.audit.record({
        action: 'auth:change-password',
        outcome: 'denied',
        actorId: user.id,
        resourceType: 'users',
        resourceId: user.id,
      });
      throw new BadRequestException('The current password is incorrect');
    }
    if (passwordContainsIdentity(newPassword, user.email, user.firstName, user.lastName)) {
      throw new ConflictException('The password must not contain the email or name');
    }
    const now = new Date();
    await this.users.update(
      { id: user.id },
      { passwordHash: await this.passwordHasher.hash(newPassword), passwordChangedAt: now, sessionsValidAfter: now },
    );
    await this.sessions.revokeAll(user.id, 'password_changed');
    await this.audit.record({ action: 'auth:change-password', outcome: 'success', actorId: user.id, resourceType: 'users', resourceId: user.id });
    await this.notifications
      .send({ channel: 'email', to: user.email, userId: user.id, template: 'password-changed', data: { firstName: user.firstName, resetLink: webUrl('/forgot-password') } })
      .catch(() => undefined);
  }

  async me(user: AuthUser) {
    const contact = await this.users.createQueryBuilder('u').where('u.id = :id', { id: user.id }).getOne();
    return {
      id: user.id,
      email: user.email,
      emailVerified: contact?.emailVerifiedAt != null,
      phone: contact?.phone ? maskPhone(contact.phone) : null,
      firstName: user.firstName,
      lastName: user.lastName,
      department: user.department,
      status: user.status,
      roles: user.roles,
      level: user.level,
      isSuperAdmin: user.isSuperAdmin,
      mfaEnabled: await this.mfa.isEnrolled(user.id),
      mfaVerified: user.mfa,
      grants: user.grants,
    };
  }

  async mfaStatus(user: AuthUser) {
    const enabled = await this.mfa.isEnrolled(user.id);
    return { enabled, recoveryCodesRemaining: enabled ? await this.mfa.remainingRecoveryCodes(user.id) : 0 };
  }

  async enrollMfa(user: AuthUser) {
    const enrollment = await this.mfa.enroll(user.id, user.email);
    await this.audit.record({ action: 'auth:mfa-enroll', outcome: 'success', actorId: user.id, resourceType: 'users', resourceId: user.id });
    return enrollment;
  }

  async confirmMfa(user: AuthUser, code: string) {
    if (!(await this.mfa.confirm(user.id, code))) throw new BadRequestException('Invalid or expired code');
    const recoveryCodes = await this.mfa.generateRecoveryCodes(user.id);
    await this.audit.record({ action: 'auth:mfa-enable', outcome: 'success', actorId: user.id, resourceType: 'users', resourceId: user.id });
    await this.notifyMfaChange(user, 'authenticator app enabled');
    return { recoveryCodes };
  }

  async regenerateRecoveryCodes(user: AuthUser) {
    const recoveryCodes = await this.mfa.generateRecoveryCodes(user.id);
    await this.audit.record({ action: 'auth:mfa-recovery-codes', outcome: 'success', actorId: user.id, resourceType: 'users', resourceId: user.id });
    await this.notifyMfaChange(user, 'backup codes regenerated');
    return { recoveryCodes };
  }

  async disableMfa(user: AuthUser): Promise<void> {
    await this.mfa.disable(user.id);
    await this.audit.record({ action: 'auth:mfa-disable', outcome: 'success', actorId: user.id, resourceType: 'users', resourceId: user.id });
    await this.notifyMfaChange(user, 'authenticator app removed');
  }

  private async notifyMfaChange(user: AuthUser, change: string): Promise<void> {
    await this.notifications
      .send({ channel: 'email', to: user.email, userId: user.id, template: 'mfa-changed', data: { firstName: user.firstName, change, notMeLink: webUrl('/forgot-password') } })
      .catch(() => undefined);
  }
}
