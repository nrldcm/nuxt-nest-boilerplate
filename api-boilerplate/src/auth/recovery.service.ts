import { ConflictException, ForbiddenException, Injectable, Logger, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { In, LessThan, type DataSource } from 'typeorm';
import { AccessControlService } from '../access-control/access-control.service.js';
import { covers } from '../access-control/delegation.js';
import { change, personLabel } from '../audit/audit-changes.js';
import { AuditService } from '../audit/audit.service.js';
import { toPage, type Page } from '../common/http/pagination.js';
import { SlidingWindowLimiter } from '../common/sliding-window-limiter.js';
import { webUrl } from '../common/web-url.js';
import { newId } from '../database/columns.js';
import { UserEntity } from '../users/entities/user.entity.js';
import type { ListRecoveryQuery, RecoveryRequestView } from '../users/user-approval.schemas.js';
import { AccountRecoveryRequestEntity } from './entities/account-tokens.entities.js';
import { SessionsService } from './sessions/sessions.service.js';
import { MfaSessionEntity } from './entities/user-security.entities.js';
import { MfaResetPort, MfaSessionPort, NotifierPort } from './identity-ports.js';
import { RateLimitedException } from './rate-limited.exception.js';
import { RoleCatalog } from './role-catalog.service.js';
import type { AuthUser } from './auth-user.js';

export const RECOVERY_TTL_MS = 7 * 24 * 3_600_000;

@Injectable()
export class RecoveryService {
  private readonly logger = new Logger(RecoveryService.name);
  private readonly perIp = new SlidingWindowLimiter(5, 3_600_000);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly audit: AuditService,
    private readonly access: AccessControlService,
    private readonly sessions: SessionsService,
    private readonly notifier: NotifierPort,
    private readonly mfaSessions: MfaSessionPort,
    private readonly mfaReset: MfaResetPort,
    private readonly catalog: RoleCatalog,
  ) {}

  private get users() {
    return this.dataSource.getRepository(UserEntity);
  }

  private get requests() {
    return this.dataSource.getRepository(AccountRecoveryRequestEntity);
  }

  private async safely(task: Promise<unknown>, what: string): Promise<void> {
    try {
      await task;
    } catch (error) {
      this.logger.error(`${what} failed`, error instanceof Error ? error.stack : error);
    }
  }

  /** The mfaToken proves the password was right; the request itself always answers 202. */
  async request(mfaToken: string, reason: string, ip: string | null): Promise<void> {
    const limit = this.perIp.hit(ip ?? 'unknown');
    if (!limit.allowed) throw new RateLimitedException(limit.retryAfterSeconds);
    const userId = await this.mfaSessions.resolveUserId(mfaToken);
    const user = userId ? await this.users.findOneBy({ id: userId, status: 'active' }) : null;
    if (!user) throw new UnauthorizedException({ message: 'The sign-in session is invalid or has expired', errorCode: 'invalid_token' });

    const now = new Date();
    const open = await this.requests.findOne({
      where: { userId: user.id, status: 'open' },
      order: { createdAt: 'DESC' },
    });
    if (open && open.createdAt.getTime() + RECOVERY_TTL_MS > now.getTime()) return;

    const id = newId();
    await this.dataSource.transaction(async (manager) => {
      if (open) {
        await manager.getRepository(AccountRecoveryRequestEntity).update({ id: open.id, status: 'open' }, { status: 'expired' });
      }
      await manager.getRepository(AccountRecoveryRequestEntity).insert({
        id,
        userId: user.id,
        status: 'open',
        reason,
        requestedIp: ip,
        decidedById: null,
        decidedAt: null,
        createdAt: now,
      });
      await this.audit.record(
        { action: 'auth:recovery-request', outcome: 'success', actorId: user.id, resourceType: 'users', resourceId: user.id, details: { requestId: id } },
        manager,
      );
    });

    await this.safely(
      this.notifier.send({
        channel: 'email',
        to: user.email,
        userId: user.id,
        template: 'notification',
        data: {
          firstName: user.firstName,
          title: 'We received your recovery request',
          body: 'An administrator will review it. If this was not you, reset your password now. The request expires in 7 days.',
          notMeLink: webUrl('/forgot-password'),
        },
      }),
      'recovery acknowledgement',
    );
    for (const admin of await this.resetters()) {
      await this.safely(
        this.notifier.send({
          channel: 'email',
          to: admin.email,
          userId: admin.id,
          template: 'recovery-request-admin',
          data: {
            userName: `${user.firstName} ${user.lastName}`,
            userEmail: user.email,
            reason,
            reviewLink: webUrl('/users/recovery-requests'),
          },
        }),
        'recovery admin notice',
      );
    }
  }

  /** Active users who hold users:reset-mfa without conditions. */
  private async resetters(): Promise<UserEntity[]> {
    const roles = [...(await this.catalog.roles()).values()].filter((r) =>
      r.grants.some((g) => g.condition === null && covers(g.permission, 'users:reset-mfa')),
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

  private async expireOld(now: Date): Promise<void> {
    await this.requests.update({ status: 'open', createdAt: LessThan(new Date(now.getTime() - RECOVERY_TTL_MS)) }, { status: 'expired' });
  }

  async list(query: ListRecoveryQuery): Promise<Page<RecoveryRequestView>> {
    await this.expireOld(new Date());
    const where = query.status ? { status: query.status } : {};
    const [rows, total] = await this.requests.findAndCount({
      where,
      order: { createdAt: 'DESC', id: 'ASC' },
      skip: (query.page - 1) * query.limit,
      take: query.limit,
    });
    const users = rows.length ? await this.users.find({ where: { id: In(rows.map((r) => r.userId)) }, withDeleted: true }) : [];
    const byId = new Map(users.map((u) => [u.id, u]));
    const items = rows.map((r) => ({
      id: r.id,
      userId: r.userId,
      email: byId.get(r.userId)?.email ?? '',
      firstName: byId.get(r.userId)?.firstName ?? '',
      lastName: byId.get(r.userId)?.lastName ?? '',
      status: r.status,
      reason: r.reason,
      decidedById: r.decidedById,
      decidedAt: r.decidedAt?.toISOString() ?? null,
      createdAt: r.createdAt.toISOString(),
      expiresAt: new Date(r.createdAt.getTime() + RECOVERY_TTL_MS).toISOString(),
    }));
    return toPage(items, total, query);
  }

  private async loadOpen(actor: AuthUser, id: string) {
    const now = new Date();
    await this.expireOld(now);
    const request = await this.requests.findOneBy({ id });
    if (!request) throw new NotFoundException('Recovery request not found');
    if (request.status !== 'open') throw new ConflictException(`This request is already ${request.status}`);
    if (request.userId === actor.id) throw new ForbiddenException('You cannot decide your own recovery request');
    const target = await this.users.findOne({ where: { id: request.userId }, relations: { roles: true } });
    if (!target) throw new NotFoundException('Recovery request not found');
    const targetLevel = Math.max(0, ...(target.roles ?? []).map((r) => r.level));
    if (targetLevel >= actor.level) {
      throw new ForbiddenException('You cannot manage a user whose role level is equal to or higher than yours');
    }
    await this.access.enforce(
      actor,
      'users:reset-mfa',
      { id: target.id, email: target.email, department: target.department, status: target.status, createdById: target.createdById },
      target.id,
    );
    return { request, target };
  }

  async approve(actor: AuthUser, id: string): Promise<void> {
    const { request, target } = await this.loadOpen(actor, id);
    const now = new Date();
    await this.dataSource.transaction(async (manager) => {
      const claimed = await manager
        .getRepository(AccountRecoveryRequestEntity)
        .createQueryBuilder()
        .update()
        .set({ status: 'approved', decidedById: actor.id, decidedAt: now })
        .where('id = :id AND status = :status', { id: request.id, status: 'open' })
        .updateEntity(false)
        .execute();
      if (claimed.affected !== 1) throw new ConflictException('This request was already decided');
      await manager.getRepository(UserEntity).update({ id: target.id }, { sessionsValidAfter: now, failedLoginCount: 0, lockedUntil: null });
      await manager
        .getRepository(MfaSessionEntity)
        .createQueryBuilder()
        .update()
        .set({ expiresAt: now })
        .where('user_id = :userId AND completed_at IS NULL AND expires_at > :now', { userId: target.id, now })
        .execute();
      await this.mfaReset.resetAll(target.id, manager);
      await this.audit.record(
        { action: 'users:reset-mfa', outcome: 'success', actorId: actor.id, resourceType: 'users', resourceId: target.id, details: { requestId: request.id }, targetLabel: personLabel(target), changes: { twoStepVerification: change('On', 'Reset') } },
        manager,
      );
      await this.audit.record(
        { action: 'auth:recovery-decision', outcome: 'success', actorId: actor.id, resourceType: 'users', resourceId: target.id, details: { requestId: request.id, decision: 'approved' }, targetLabel: personLabel(target) },
        manager,
      );
    });
    await this.sessions.revokeAll(target.id, 'mfa_reset');
    await this.notifyDecision(target, 'approved');
  }

  async reject(actor: AuthUser, id: string): Promise<void> {
    const { request, target } = await this.loadOpen(actor, id);
    const claimed = await this.requests
      .createQueryBuilder()
      .update()
      .set({ status: 'rejected', decidedById: actor.id, decidedAt: new Date() })
      .where('id = :id AND status = :status', { id: request.id, status: 'open' })
      .updateEntity(false)
      .execute();
    if (claimed.affected !== 1) throw new ConflictException('This request was already decided');
    await this.audit.record({
      action: 'auth:recovery-decision',
      outcome: 'success',
      actorId: actor.id,
      resourceType: 'users',
      resourceId: target.id,
      details: { requestId: request.id, decision: 'rejected' },
      targetLabel: personLabel(target),
    });
    await this.notifyDecision(target, 'rejected');
  }

  private async notifyDecision(user: UserEntity, decision: 'approved' | 'rejected'): Promise<void> {
    const data = { firstName: user.firstName, decision, loginLink: webUrl('/login') };
    await this.safely(this.notifier.send({ channel: 'email', to: user.email, userId: user.id, template: 'recovery-decision', data }), 'recovery decision email');
    if (user.phone && user.phoneVerifiedAt) {
      await this.safely(this.notifier.send({ channel: 'sms', to: user.phone, userId: user.id, template: 'recovery-decision', data }), 'recovery decision sms');
    }
  }
}
