import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AuthenticationStorage,
  type MfaStore,
  type RefreshTokenRecord,
  type RefreshTokenStore,
  type TotpRecord,
} from '@nestjs/authentication';
import { DataSource, LessThan, LessThanOrEqual, MoreThan, type Repository } from 'typeorm';
import { newId } from '../../database/columns.js';
import { isUniqueViolation } from '../../database/errors.js';
import {
  MfaFailureEntity,
  MfaRecoveryCodeEntity,
  MfaTotpEntity,
  RefreshTokenEntity,
  RefreshTokenRevocationEntity,
} from '../entities/auth-store.entities.js';

const UNKNOWN_FAMILY_RETENTION_MS = 400 * 24 * 60 * 60 * 1000;
const SWEEP_INTERVAL_MS = 60_000;

/**
 * Refresh-token and MFA storage on the application database. Every race-sensitive
 * method is a single conditional write, as the storage contracts require, and works
 * the same on PostgreSQL, MySQL and SQL Server.
 */
@Injectable()
export class TypeOrmAuthenticationStore implements RefreshTokenStore, MfaStore {
  private lastSweep = 0;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    storage?: AuthenticationStorage,
  ) {
    storage?.registerSource({ refreshTokens: this, mfa: this });
  }

  private get tokens(): Repository<RefreshTokenEntity> {
    return this.dataSource.getRepository(RefreshTokenEntity);
  }

  private get revocations(): Repository<RefreshTokenRevocationEntity> {
    return this.dataSource.getRepository(RefreshTokenRevocationEntity);
  }

  private get totp(): Repository<MfaTotpEntity> {
    return this.dataSource.getRepository(MfaTotpEntity);
  }

  private get recoveryCodes(): Repository<MfaRecoveryCodeEntity> {
    return this.dataSource.getRepository(MfaRecoveryCodeEntity);
  }

  private get failures(): Repository<MfaFailureEntity> {
    return this.dataSource.getRepository(MfaFailureEntity);
  }

  async getRefreshToken(id: string): Promise<RefreshTokenRecord | undefined> {
    const row = await this.tokens.findOneBy({ id });
    if (!row) return undefined;
    const record: RefreshTokenRecord = {
      id: row.id,
      familyId: row.familyId,
      userId: row.userId,
      createdAt: row.createdAt,
      expiresAt: row.expiresAt,
      familyExpiresAt: row.familyExpiresAt,
    };
    if (row.usedAt) record.usedAt = row.usedAt;
    if (row.claims) record.claims = row.claims;
    return record;
  }

  async saveRefreshToken(record: RefreshTokenRecord): Promise<void> {
    await this.tokens.insert({
      id: record.id,
      familyId: record.familyId,
      userId: record.userId,
      createdAt: record.createdAt,
      expiresAt: record.expiresAt,
      familyExpiresAt: record.familyExpiresAt,
      usedAt: record.usedAt ?? null,
      claims: (record.claims as Record<string, any> | undefined) ?? null,
    });
    await this.sweep(record.createdAt);
  }

  async markRefreshTokenUsed(id: string, at: Date): Promise<boolean> {
    const result = await this.tokens
      .createQueryBuilder()
      .update()
      .set({ usedAt: at })
      .where('id = :id', { id })
      .andWhere('used_at IS NULL')
      .execute();
    return result.affected === 1;
  }

  async revokeRefreshTokenFamily(familyId: string): Promise<void> {
    const latest = await this.tokens.findOne({ where: { familyId }, order: { familyExpiresAt: 'DESC' } });
    await this.insertRevocation(
      familyId,
      latest?.userId ?? '',
      latest?.familyExpiresAt ?? new Date(Date.now() + UNKNOWN_FAMILY_RETENTION_MS),
    );
  }

  async isRefreshTokenFamilyRevoked(familyId: string): Promise<boolean> {
    return this.revocations.existsBy({ familyId });
  }

  async revokeUserRefreshTokens(userId: string): Promise<void> {
    const families = await this.tokens
      .createQueryBuilder('t')
      .select('t.familyId', 'familyId')
      .addSelect('MAX(t.familyExpiresAt)', 'expiresAt')
      .where('t.userId = :userId', { userId })
      .groupBy('t.familyId')
      .getRawMany<{ familyId: string; expiresAt: Date | string }>();
    for (const family of families) {
      await this.insertRevocation(family.familyId, userId, new Date(family.expiresAt));
    }
  }

  private async insertRevocation(familyId: string, userId: string, expiresAt: Date): Promise<void> {
    try {
      await this.revocations.insert({ familyId, userId, revokedAt: new Date(), expiresAt });
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
    }
  }

  private async sweep(now: Date): Promise<void> {
    if (now.getTime() - this.lastSweep < SWEEP_INTERVAL_MS) return;
    this.lastSweep = now.getTime();
    await this.tokens.delete({ familyExpiresAt: LessThan(now) });
    await this.revocations.delete({ expiresAt: LessThan(now) });
  }

  async getTotp(userId: string): Promise<TotpRecord | undefined> {
    const row = await this.totp.findOneBy({ userId });
    if (!row) return undefined;
    const record: TotpRecord = { secret: row.secret, confirmed: row.confirmed };
    if (row.pendingSecret !== null) record.pendingSecret = row.pendingSecret;
    if (row.lastUsedStep !== null) record.lastUsedStep = row.lastUsedStep;
    return record;
  }

  async saveTotp(userId: string, record: TotpRecord | null): Promise<void> {
    if (record === null) {
      await this.totp.delete({ userId });
      return;
    }
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (await this.updateTotp(userId, record)) return;
      try {
        await this.totp.insert({
          userId,
          secret: record.secret,
          confirmed: record.confirmed,
          pendingSecret: record.pendingSecret ?? null,
          lastUsedStep: record.lastUsedStep ?? null,
        });
        return;
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
      }
    }
    throw new Error('Could not save the TOTP record');
  }

  private async updateTotp(userId: string, record: TotpRecord): Promise<boolean> {
    const query = this.totp.createQueryBuilder().update();
    const column = query.escape('last_used_step');
    const values: Record<string, unknown> = {
      secret: record.secret,
      confirmed: record.confirmed,
      pendingSecret: record.pendingSecret ?? null,
    };
    if (record.lastUsedStep !== undefined) {
      values.lastUsedStep = () => `CASE WHEN ${column} IS NULL OR ${column} < :step THEN :step ELSE ${column} END`;
    }
    const result = await query
      .set(values)
      .where('user_id = :userId', { userId })
      .setParameter('step', record.lastUsedStep ?? null)
      .execute();
    return result.affected === 1;
  }

  async claimTotpStep(userId: string, step: number): Promise<boolean> {
    const result = await this.totp
      .createQueryBuilder()
      .update()
      .set({ lastUsedStep: step })
      .where('user_id = :userId', { userId })
      .andWhere('(last_used_step IS NULL OR last_used_step < :step)', { step })
      .execute();
    return result.affected === 1;
  }

  async saveRecoveryCodes(userId: string, hashes: string[]): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      const repository = manager.getRepository(MfaRecoveryCodeEntity);
      await repository.delete({ userId });
      if (hashes.length > 0) await repository.insert(hashes.map((hash) => ({ id: newId(), userId, hash })));
    });
  }

  async consumeRecoveryCode(userId: string, hash: string): Promise<boolean> {
    const result = await this.recoveryCodes.delete({ userId, hash });
    return result.affected === 1;
  }

  async countRecoveryCodes(userId: string): Promise<number> {
    return this.recoveryCodes.countBy({ userId });
  }

  async recordMfaFailure(userId: string, windowMs: number, now: number): Promise<number> {
    const threshold = new Date(now - windowMs);
    await this.failures.insert({ id: newId(), userId, at: new Date(now) });
    await this.failures.delete({ userId, at: LessThanOrEqual(threshold) });
    return this.failures.countBy({ userId, at: MoreThan(threshold) });
  }

  async countMfaFailures(userId: string, windowMs: number, now: number): Promise<number> {
    return this.failures.countBy({ userId, at: MoreThan(new Date(now - windowMs)) });
  }

  async clearMfaFailures(userId: string): Promise<void> {
    await this.failures.delete({ userId });
  }
}
