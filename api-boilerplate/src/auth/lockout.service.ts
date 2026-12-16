import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import type { DataSource } from 'typeorm';
import { AuditService } from '../audit/audit.service.js';
import type { Env } from '../config/env.js';
import { UserEntity } from '../users/entities/user.entity.js';

@Injectable()
export class LockoutService {
  private readonly maxAttempts: number;
  private readonly lockoutMs: number;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly audit: AuditService,
    config: ConfigService<Env, true>,
  ) {
    this.maxAttempts = config.get('LOGIN_MAX_ATTEMPTS', { infer: true });
    this.lockoutMs = config.get('LOGIN_LOCKOUT_MINUTES', { infer: true }) * 60_000;
  }

  private get users() {
    return this.dataSource.getRepository(UserEntity);
  }

  /** Two atomic statements so the count and the lock stay correct under concurrent failures on every dialect. */
  async recordFailure(userId: string, now: Date = new Date()): Promise<void> {
    const qb = this.users.createQueryBuilder().update();
    const count = qb.escape('failed_login_count');
    const lockedUntil = qb.escape('locked_until');
    await qb
      .set({
        failedLoginCount: () =>
          `CASE WHEN ${lockedUntil} IS NOT NULL AND ${lockedUntil} <= :now THEN 1 ELSE ${count} + 1 END`,
      })
      .where('id = :id', { id: userId, now })
      .callListeners(false)
      .updateEntity(false)
      .execute();
    await this.lockWhenUsedUp(userId, now);
  }

  private async lockWhenUsedUp(userId: string, now: Date): Promise<void> {
    const locked = await this.users
      .createQueryBuilder()
      .update()
      .set({ lockedUntil: new Date(now.getTime() + this.lockoutMs) })
      .where('id = :id', { id: userId })
      .andWhere('failed_login_count >= :max', { max: this.maxAttempts })
      .andWhere('(locked_until IS NULL OR locked_until <= :now)', { now })
      .updateEntity(false)
      .execute();
    if (locked.affected === 1) {
      await this.audit.record({
        action: 'auth:lockout',
        outcome: 'success',
        actorId: userId,
        resourceType: 'users',
        resourceId: userId,
        details: { minutes: this.lockoutMs / 60_000 },
      });
    }
  }

  /**
   * Takes one of the remaining tries before a code is checked, so guesses sent at the same moment cannot outrun the lock.
   * False when the account is locked or every try is in use. Call `giveBack` when the code was right (or never checked)
   * and `settle` when it was wrong.
   */
  async reserve(userId: string, now: Date = new Date()): Promise<boolean> {
    const qb = this.users.createQueryBuilder().update();
    const count = qb.escape('failed_login_count');
    const lockedUntil = qb.escape('locked_until');
    const taken = await qb
      .set({ failedLoginCount: () => `CASE WHEN ${lockedUntil} IS NOT NULL THEN 1 ELSE ${count} + 1 END`, lockedUntil: null })
      .where('id = :id', { id: userId })
      .andWhere('((locked_until IS NULL AND failed_login_count < :max) OR locked_until <= :now)', { max: this.maxAttempts, now })
      .callListeners(false)
      .updateEntity(false)
      .execute();
    if (taken.affected === 1) return true;
    // Every try is in use. Lock now, so tries that were never given back (a crash) free themselves when the lock ends.
    await this.lockWhenUsedUp(userId, now);
    return false;
  }

  async giveBack(userId: string): Promise<void> {
    const qb = this.users.createQueryBuilder().update();
    const count = qb.escape('failed_login_count');
    await qb
      .set({ failedLoginCount: () => `${count} - 1` })
      .where('id = :id AND failed_login_count > 0', { id: userId })
      .callListeners(false)
      .updateEntity(false)
      .execute();
  }

  /** A reserved try was wrong: it stays counted, and the last one locks the account. */
  async settle(userId: string, now: Date = new Date()): Promise<void> {
    await this.lockWhenUsedUp(userId, now);
  }

  async isLocked(userId: string, now: Date = new Date()): Promise<boolean> {
    const user = await this.users.findOne({ where: { id: userId }, select: { id: true, lockedUntil: true } });
    return !!user?.lockedUntil && user.lockedUntil > now;
  }
}
