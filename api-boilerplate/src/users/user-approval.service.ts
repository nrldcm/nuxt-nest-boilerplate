import { ConflictException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { In, type DataSource, type EntityManager } from 'typeorm';
import { AccessControlService } from '../access-control/access-control.service.js';
import { assertCanAssign, type RuleInput } from '../access-control/delegation.js';
import { change, diffFields, personLabel } from '../audit/audit-changes.js';
import { AuditService } from '../audit/audit.service.js';
import type { AuthUser } from '../auth/auth-user.js';
import { UserIdentityEntity } from '../auth/oauth/entities/oauth.entities.js';
import { EmailVerificationTokenEntity, PasswordResetTokenEntity } from '../auth/entities/account-tokens.entities.js';
import { SessionsService } from '../auth/sessions/sessions.service.js';
import { NotifierPort, SettingsPort } from '../auth/identity-ports.js';
import { webUrl } from '../common/web-url.js';
import { RoleEntity } from '../roles/entities/role.entity.js';
import { UserEntity } from './entities/user.entity.js';
import type { ApproveUserInput } from './user-approval.schemas.js';
import { toUserResponse, userResource } from './users.service.js';
import type { UserResponse } from './users.schemas.js';

const grantsOf = (role: RoleEntity): RuleInput[] =>
  (role.grants ?? []).map((g) => ({ permission: g.permission?.code ?? '', condition: g.condition, fields: g.fields }));

@Injectable()
export class UserApprovalService {
  private readonly logger = new Logger(UserApprovalService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly access: AccessControlService,
    private readonly audit: AuditService,
    private readonly sessions: SessionsService,
    private readonly notifier: NotifierPort,
    private readonly settings: SettingsPort,
  ) {}

  private get users() {
    return this.dataSource.getRepository(UserEntity);
  }

  private async loadPending(actor: AuthUser, id: string): Promise<UserEntity> {
    if (id === actor.id) throw new ForbiddenException('You cannot perform this action on your own account');
    const target = await this.users.findOne({ where: { id }, relations: { roles: true } });
    if (!target) throw new NotFoundException('User not found');
    await this.access.enforce(actor, 'users:approve', userResource(target), id);
    if (target.status !== 'pending') throw new ConflictException('Only pending sign-ups can be approved or rejected');
    return target;
  }

  private async resolveRoles(actor: AuthUser, roleIds: string[]): Promise<RoleEntity[]> {
    const roles = await this.dataSource
      .getRepository(RoleEntity)
      .find({ where: { id: In(roleIds) }, relations: { grants: { permission: true } } });
    if (roles.length !== roleIds.length) throw new NotFoundException('One or more roles do not exist');
    const tooHigh = roles.filter((role) => role.level >= actor.level);
    if (tooHigh.length > 0) {
      throw new ForbiddenException(`You cannot assign roles at or above your own level: ${tooHigh.map((r) => r.name).join(', ')}`);
    }
    for (const role of roles) assertCanAssign(actor, role.name, grantsOf(role));
    return roles;
  }

  private async safely(task: Promise<unknown>, what: string): Promise<void> {
    try {
      await task;
    } catch (error) {
      this.logger.error(`${what} failed`, error instanceof Error ? error.stack : error);
    }
  }

  async approve(actor: AuthUser, id: string, input: ApproveUserInput): Promise<UserResponse> {
    const target = await this.loadPending(actor, id);
    const signup = await this.settings.signup();
    if (signup.requireEmailVerification && !target.emailVerifiedAt) {
      throw new ConflictException({ message: 'The email address has not been verified yet', errorCode: 'email_not_verified' });
    }
    const roles = await this.resolveRoles(actor, input.roleIds);
    const department = input.department === undefined ? target.department : input.department;
    await this.access.enforce(actor, 'users:approve', userResource({ ...target, department }), id);

    const now = new Date();
    await this.dataSource.transaction(async (manager) => {
      const result = await manager
        .createQueryBuilder()
        .update(UserEntity)
        .set({ status: 'active', approvedById: actor.id, approvedAt: now, department, failedLoginCount: 0, lockedUntil: null })
        .where('id = :id AND status = :status AND row_version = :version', { id, status: 'pending', version: target.rowVersion })
        .execute();
      if (result.affected !== 1) throw new ConflictException('The sign-up was modified or decided concurrently; reload it and try again');
      await this.replaceRoles(manager, id, target.roles ?? [], roles);
      await this.audit.record(
        {
          action: 'users:approve',
          outcome: 'success',
          actorId: actor.id,
          resourceType: 'users',
          resourceId: id,
          details: { roles: roles.map((r) => r.name), department, source: target.signupSource },
          targetLabel: personLabel(target),
          changes: {
            status: change('pending', 'active'),
            roles: change([], roles.map((r) => r.name)),
            ...diffFields({ department: target.department }, { department }),
          },
        },
        manager,
      );
    });

    const data = { firstName: target.firstName, loginLink: webUrl('/login'), roles: roles.map((r) => r.name) };
    await this.safely(
      this.notifier.send({ channel: 'email', to: target.email, userId: id, template: 'account-approved', data }),
      'onboarding email',
    );
    if (target.phone && target.phoneVerifiedAt && (await this.settings.onboardingSmsEnabled())) {
      await this.safely(this.notifier.send({ channel: 'sms', to: target.phone, userId: id, template: 'account-approved', data }), 'onboarding sms');
    }
    const approved = await this.users.findOneOrFail({ where: { id }, relations: { roles: true } });
    return toUserResponse(approved);
  }

  async reject(actor: AuthUser, id: string, reason?: string): Promise<void> {
    const target = await this.loadPending(actor, id);
    const now = new Date();
    await this.dataSource.transaction(async (manager) => {
      const result = await manager
        .createQueryBuilder()
        .update(UserEntity)
        .set({ email: `deleted+${id}@deleted.invalid`, status: 'suspended', sessionsValidAfter: now, deletedAt: now, phone: null })
        .where('id = :id AND status = :status AND row_version = :version', { id, status: 'pending', version: target.rowVersion })
        .execute();
      if (result.affected !== 1) throw new ConflictException('The sign-up was modified or decided concurrently; reload it and try again');
      await manager.getRepository(UserIdentityEntity).delete({ userId: id });
      await manager
        .createQueryBuilder()
        .update(PasswordResetTokenEntity)
        .set({ usedAt: now })
        .where('user_id = :id AND used_at IS NULL', { id })
        .execute();
      await manager
        .createQueryBuilder()
        .update(EmailVerificationTokenEntity)
        .set({ usedAt: now })
        .where('user_id = :id AND used_at IS NULL', { id })
        .execute();
      await this.audit.record(
        { action: 'users:reject', outcome: 'success', actorId: actor.id, resourceType: 'users', resourceId: id, details: { email: target.email, reason: reason ?? null }, targetLabel: personLabel(target), changes: { status: change('pending', 'rejected') } },
        manager,
      );
    });
    await this.sessions.revokeAll(id, 'suspended');
    await this.safely(
      this.notifier.send({
        channel: 'email',
        to: target.email,
        userId: id,
        template: 'account-rejected',
        data: { firstName: target.firstName, reason: reason ?? null },
      }),
      'rejection email',
    );
  }

  private async replaceRoles(manager: EntityManager, userId: string, current: RoleEntity[], next: RoleEntity[]) {
    const currentIds = new Set(current.map((r) => r.id));
    const nextIds = new Set(next.map((r) => r.id));
    await manager
      .createQueryBuilder()
      .relation(UserEntity, 'roles')
      .of(userId)
      .addAndRemove(
        next.filter((r) => !currentIds.has(r.id)).map((r) => r.id),
        current.filter((r) => !nextIds.has(r.id)).map((r) => r.id),
      );
  }
}
