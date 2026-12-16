import { BadRequestException, ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { PasswordHasher } from '@nestjs/authentication';
import type { DataSource, EntityManager } from 'typeorm';
import { covers } from '../access-control/delegation.js';
import { personLabel } from '../audit/audit-changes.js';
import { AuditService } from '../audit/audit.service.js';
import { passwordContainsIdentity } from '../common/validation.js';
import { SlidingWindowLimiter } from '../common/sliding-window-limiter.js';
import { webUrl } from '../common/web-url.js';
import { newId } from '../database/columns.js';
import { isUniqueViolation } from '../database/errors.js';
import { RoleEntity } from '../roles/entities/role.entity.js';
import { UserEntity } from '../users/entities/user.entity.js';
import type { SignupInput } from './account.schemas.js';
import { EmailVerificationPort, NotifierPort, SettingsPort } from './identity-ports.js';
import { UserIdentityEntity } from './oauth/entities/oauth.entities.js';
import type { SocialProfile } from './oauth/oauth.providers.js';
import { RoleCatalog } from './role-catalog.service.js';
import { RateLimitedException } from './rate-limited.exception.js';

export const DEFAULT_SIGNUP_ROLE = 'user';
const SIGNUP_PER_IP_PER_HOUR = 10;

@Injectable()
export class SignupService {
  private readonly logger = new Logger(SignupService.name);
  private readonly ipLimiter = new SlidingWindowLimiter(SIGNUP_PER_IP_PER_HOUR, 3_600_000);
  /** Per address, so nobody can fill a mailbox by signing up with it from many networks. */
  private readonly duplicateNotices = new SlidingWindowLimiter(3, 3_600_000);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly audit: AuditService,
    private readonly passwordHasher: PasswordHasher,
    private readonly notifier: NotifierPort,
    private readonly verification: EmailVerificationPort,
    private readonly settings: SettingsPort,
    private readonly catalog: RoleCatalog,
  ) {}

  private get users() {
    return this.dataSource.getRepository(UserEntity);
  }

  /** Side effects never fail or slow the response, so the answer is identical for new and existing emails. */
  private background(task: Promise<unknown>, what: string): void {
    task.catch((error: unknown) => this.logger.error(`${what} failed`, error instanceof Error ? error.stack : error));
  }

  async signUp(input: SignupInput, ip: string | null): Promise<void> {
    const settings = await this.settings.signup();
    if (!settings.enabled) {
      throw new ForbiddenException({ message: 'Sign-up is currently closed', errorCode: 'signup_disabled' });
    }
    const limit = this.ipLimiter.hit(ip ?? 'unknown');
    if (!limit.allowed) throw new RateLimitedException(limit.retryAfterSeconds);
    if (passwordContainsIdentity(input.password, input.email, input.firstName, input.lastName)) {
      throw new BadRequestException('The password must not contain the email or name');
    }

    // Hashed for every request, new email or not, so the timing does not reveal existing accounts.
    const passwordHash = await this.passwordHasher.hash(input.password);

    if (await this.users.existsBy({ email: input.email })) {
      this.notifyDuplicate(input.email);
      return;
    }

    const phoneTaken = input.phone ? await this.users.existsBy({ phone: input.phone }) : false;
    const id = newId();
    const verified = !settings.requireEmailVerification;
    const instantlyActive = verified && !settings.requireApproval;
    try {
      await this.dataSource.transaction(async (manager) => {
        await manager.getRepository(UserEntity).insert({
          id,
          email: input.email,
          passwordHash,
          firstName: input.firstName,
          lastName: input.lastName,
          department: null,
          status: instantlyActive ? 'active' : 'pending',
          failedLoginCount: 0,
          lockedUntil: null,
          lastLoginAt: null,
          passwordChangedAt: new Date(),
          sessionsValidAfter: null,
          createdById: null,
          phone: phoneTaken ? null : (input.phone ?? null),
          phoneVerifiedAt: null,
          emailVerifiedAt: verified ? new Date() : null,
          signupSource: 'self',
          approvedById: null,
          approvedAt: null,
        });
        if (instantlyActive) await this.grantDefaultRole(manager, id);
        await this.audit.record(
          { action: 'users:signup', outcome: 'success', resourceType: 'users', resourceId: id, details: { source: 'self', email: input.email }, targetLabel: personLabel(input) },
          manager,
        );
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        this.notifyDuplicate(input.email);
        return;
      }
      throw error;
    }

    const created = { id, email: input.email, firstName: input.firstName, lastName: input.lastName };
    if (!verified) this.background(this.verification.send(created), 'verification email');
    else if (settings.requireApproval) this.background(this.notifyAdmins(created), 'admin notification');
  }

  private notifyDuplicate(email: string): void {
    if (!this.duplicateNotices.hit(email.trim().toLowerCase()).allowed) return;
    this.background(
      this.notifier.send({ channel: 'email', to: email, template: 'signup-duplicate', data: { resetLink: webUrl('/forgot-password') } }),
      'duplicate sign-up notice',
    );
  }

  async createSocialUser(provider: string, profile: SocialProfile): Promise<void> {
    const email = profile.email!;
    const id = newId();
    const fallbackName = email.split('@')[0]!.slice(0, 100);
    try {
      await this.dataSource.transaction(async (manager) => {
        await manager.getRepository(UserEntity).insert({
          id,
          email,
          passwordHash: null,
          firstName: (profile.firstName ?? fallbackName).slice(0, 100),
          lastName: (profile.lastName ?? '-').slice(0, 100),
          department: null,
          status: 'pending',
          failedLoginCount: 0,
          lockedUntil: null,
          lastLoginAt: null,
          passwordChangedAt: null,
          sessionsValidAfter: null,
          createdById: null,
          phone: null,
          phoneVerifiedAt: null,
          emailVerifiedAt: profile.emailVerified ? new Date() : null,
          signupSource: 'social',
          approvedById: null,
          approvedAt: null,
        });
        
        await manager.getRepository(UserIdentityEntity).insert({
          id: newId(),
          userId: id,
          provider: provider as 'google' | 'facebook',
          subject: profile.subject,
          email,
          emailVerified: profile.emailVerified,
          createdAt: new Date(),
          lastUsedAt: null,
        });
        await this.audit.record(
          { action: 'users:signup', outcome: 'success', resourceType: 'users', resourceId: id, details: { source: 'social', provider, email }, targetLabel: personLabel({ firstName: profile.firstName ?? null, lastName: profile.lastName ?? null, email }) },
          manager,
        );
      });
    } catch (error) {
      if (isUniqueViolation(error)) return;
      throw error;
    }
    const created = { id, email, firstName: profile.firstName ?? fallbackName, ...(profile.lastName ? { lastName: profile.lastName } : {}) };
    if (profile.emailVerified) this.background(this.notifyAdmins(created), 'admin notification');
    else this.background(this.verification.send(created), 'verification email');
  }

  /** Called once a sign-up's email is verified: queue it for admins, or activate it when approval is switched off. */
  async onEmailVerified(userId: string): Promise<void> {
    const user = await this.users.findOneBy({ id: userId });
    if (!user || user.status !== 'pending' || user.signupSource === 'admin') return;
    const settings = await this.settings.signup();
    if (settings.requireApproval) {
      await this.notifyAdmins(user);
      return;
    }
    await this.dataSource.transaction(async (manager) => {
      const result = await manager
        .createQueryBuilder()
        .update(UserEntity)
        .set({ status: 'active', approvedAt: new Date() })
        .where('id = :id AND status = :status', { id: userId, status: 'pending' })
        .execute();
      if (result.affected !== 1) return;
      await this.grantDefaultRole(manager, userId);
      await this.audit.record(
        { action: 'users:approve', outcome: 'success', resourceType: 'users', resourceId: userId, details: { automatic: true } },
        manager,
      );
    });
  }

  private async grantDefaultRole(manager: EntityManager, userId: string): Promise<void> {
    const role = await manager.getRepository(RoleEntity).findOneBy({ name: DEFAULT_SIGNUP_ROLE });
    if (role) await manager.createQueryBuilder().relation(UserEntity, 'roles').of(userId).add(role.id);
  }

  /** Active users who hold users:approve without conditions. */
  async approvers(): Promise<UserEntity[]> {
    const roles = [...(await this.catalog.roles()).values()].filter((r) =>
      r.grants.some((g) => g.condition === null && covers(g.permission, 'users:approve')),
    );
    if (roles.length === 0) return [];
    const rows = await this.users
      .createQueryBuilder('u')
      .innerJoin('u.roles', 'r')
      .where('r.id IN (:...roleIds)', { roleIds: roles.map((r) => r.id) })
      .andWhere('u.status = :status', { status: 'active' })
      .getMany();
    return [...new Map(rows.map((u) => [u.id, u])).values()];
  }

  async notifyAdmins(applicant: { id: string; email: string; firstName: string; lastName?: string }): Promise<void> {
    const admins = await this.approvers();
    await Promise.allSettled(
      admins.map((admin) =>
        this.notifier.send({
          channel: 'email',
          to: admin.email,
          userId: admin.id,
          template: 'signup-received-admin',
          data: { applicantName: `${applicant.firstName} ${applicant.lastName ?? ''}`.trim(), applicantEmail: applicant.email, reviewLink: webUrl('/users?status=pending') },
        }),
      ),
    );
  }
}
