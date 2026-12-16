import { BadRequestException, ConflictException, Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { PasswordHasher } from '@nestjs/authentication';
import { LessThan, type DataSource } from 'typeorm';
import { EMAIL_PAUSE_AFTER_RESET_MS } from './mfa-methods.service.js';
import { AuditService } from '../audit/audit.service.js';
import { SlidingWindowLimiter } from '../common/sliding-window-limiter.js';
import { passwordContainsIdentity } from '../common/validation.js';
import { webUrl } from '../common/web-url.js';
import { newId } from '../database/columns.js';
import { UserEntity } from '../users/entities/user.entity.js';
import { PasswordResetTokenEntity } from './entities/account-tokens.entities.js';
import { MfaSessionEntity } from './entities/user-security.entities.js';
import { NotifierPort } from './identity-ports.js';
import { randomToken, sha256Hex } from './oauth/oauth-crypto.js';
import { SessionsService } from './sessions/sessions.service.js';
import { RateLimitedException } from './rate-limited.exception.js';

export const RESET_TOKEN_TTL_MS = 30 * 60_000;
const HOUR_MS = 3_600_000;
/** Used links are kept this long: see EMAIL_PAUSE_AFTER_RESET_MS, which looks at them. */
const TOKEN_RETENTION_MS = EMAIL_PAUSE_AFTER_RESET_MS + 24 * HOUR_MS;

export const invalidTokenError = () =>
  new BadRequestException({ message: 'This link is invalid or has expired', errorCode: 'invalid_token' });

@Injectable()
export class PasswordResetService {
  private readonly logger = new Logger(PasswordResetService.name);
  private readonly perEmail = new SlidingWindowLimiter(3, HOUR_MS);
  private readonly perIp = new SlidingWindowLimiter(10, HOUR_MS);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly audit: AuditService,
    private readonly passwordHasher: PasswordHasher,
    private readonly sessions: SessionsService,
    private readonly notifier: NotifierPort,
  ) {}

  private get users() {
    return this.dataSource.getRepository(UserEntity);
  }

  private get resetTokens() {
    return this.dataSource.getRepository(PasswordResetTokenEntity);
  }

  /**
   * The caller always answers 202. Over the per-IP limit it answers 429 (that says nothing about the email);
   * over the per-email limit the request is dropped silently, so a repeated email cannot be told apart.
   */
  async forgot(email: string, ip: string | null): Promise<void> {
    const ipLimit = this.perIp.hit(ip ?? 'unknown');
    if (!ipLimit.allowed) throw new RateLimitedException(ipLimit.retryAfterSeconds);
    if (!this.perEmail.hit(sha256Hex(email)).allowed) return;

    const user = await this.users.findOneBy({ email, status: 'active' });
    if (!user) return;
    this.issue(user, ip).catch((error: unknown) => this.logger.error('password reset request failed', error instanceof Error ? error.stack : error));
  }

  /** Runs after the response, so the answer takes the same time for known and unknown emails. */
  async issue(user: UserEntity, ip: string | null): Promise<void> {
    const token = randomToken(32);
    const tokenHash = sha256Hex(token);
    const now = new Date();
    await this.dataSource.transaction(async (manager) => {
      const repository = manager.getRepository(PasswordResetTokenEntity);
      await repository
        .createQueryBuilder()
        .update()
        .set({ usedAt: now })
        .where('user_id = :userId AND used_at IS NULL', { userId: user.id })
        .execute();
      await repository.insert({
        id: newId(),
        userId: user.id,
        tokenHash,
        expiresAt: new Date(now.getTime() + RESET_TOKEN_TTL_MS),
        usedAt: null,
        requestedIp: ip,
        createdAt: now,
      });
      await this.audit.record(
        { action: 'auth:password-reset-request', outcome: 'success', actorId: user.id, resourceType: 'users', resourceId: user.id },
        manager,
      );
    });
    await this.resetTokens.delete({ expiresAt: LessThan(new Date(now.getTime() - TOKEN_RETENTION_MS)) }).catch(() => undefined);

    this.notifier
      .send({
        channel: 'email',
        to: user.email,
        userId: user.id,
        template: 'password-reset',
        data: { firstName: user.firstName, link: webUrl(`/reset-password#token=${token}`), minutes: RESET_TOKEN_TTL_MS / 60_000 },
      })
      .catch((error: unknown) => this.logger.error('password reset email failed', error instanceof Error ? error.stack : error));
  }

  async reset(token: string, newPassword: string): Promise<void> {
    const tokenHash = sha256Hex(token);
    const now = new Date();
    const row = await this.resetTokens.findOneBy({ tokenHash });
    const user = row ? await this.users.findOneBy({ id: row.userId }) : null;
    if (!row || !user || row.usedAt || row.expiresAt <= now || user.status !== 'active') {
      await this.audit.record({ action: 'auth:password-reset', outcome: 'denied', actorId: user?.id ?? null, resourceType: 'users', resourceId: user?.id ?? null, details: { reason: 'invalid-token' } });
      throw invalidTokenError();
    }
    if (passwordContainsIdentity(newPassword, user.email, user.firstName, user.lastName)) {
      throw new ConflictException('The password must not contain the email or name');
    }
    const passwordHash = await this.passwordHasher.hash(newPassword);

    await this.dataSource.transaction(async (manager) => {
      const claimed = await manager
        .getRepository(PasswordResetTokenEntity)
        .createQueryBuilder()
        .update()
        .set({ usedAt: now })
        .where('id = :id AND used_at IS NULL AND expires_at > :now', { id: row.id, now })
        .updateEntity(false)
        .execute();
      if (claimed.affected !== 1) throw invalidTokenError();

      await manager
        .getRepository(PasswordResetTokenEntity)
        .createQueryBuilder()
        .update()
        .set({ usedAt: now })
        .where('user_id = :userId AND used_at IS NULL', { userId: user.id })
        .execute();
      await manager
        .getRepository(MfaSessionEntity)
        .createQueryBuilder()
        .update()
        .set({ expiresAt: now })
        .where('user_id = :userId AND completed_at IS NULL AND expires_at > :now', { userId: user.id, now })
        .execute();
      await manager.getRepository(UserEntity).update(
        { id: user.id },
        { passwordHash, passwordChangedAt: now, sessionsValidAfter: now, failedLoginCount: 0, lockedUntil: null },
      );
      await this.audit.record(
        { action: 'auth:password-reset', outcome: 'success', actorId: user.id, resourceType: 'users', resourceId: user.id },
        manager,
      );
    });
    await this.sessions.revokeAll(user.id, 'password_changed');
    await this.notifyChanged(user);
  }

  private async notifyChanged(user: UserEntity): Promise<void> {
    const data = { firstName: user.firstName, resetLink: webUrl('/forgot-password') };
    const sends = [this.notifier.send({ channel: 'email', to: user.email, userId: user.id, template: 'password-changed', data })];
    if (user.phone && user.phoneVerifiedAt) {
      sends.push(this.notifier.send({ channel: 'sms', to: user.phone, userId: user.id, template: 'password-changed', data }));
    }
    for (const result of await Promise.allSettled(sends)) {
      if (result.status === 'rejected') this.logger.error('password-changed notice failed', result.reason instanceof Error ? result.reason.stack : result.reason);
    }
  }
}
