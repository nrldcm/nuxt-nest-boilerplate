import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import { LessThan, type DataSource } from 'typeorm';
import type { Env } from '../config/env.js';
import { newId } from '../database/columns.js';
import { isUniqueViolation } from '../database/errors.js';
import { SchedulerLeaseEntity } from './entities/scheduler-lease.entity.js';

/** Where leases live. The database implementation is the real one; tests use an in-memory one. */
export interface LeaseStore {
  insert(name: string, holder: string, expiresAt: Date): Promise<boolean>;
  /** Takes the lease over when it is mine or has expired. */
  takeOver(name: string, holder: string, expiresAt: Date, now: Date): Promise<boolean>;
  remove(name: string, holder: string): Promise<void>;
  purgeExpired(before: Date): Promise<void>;
}

export class TypeOrmLeaseStore implements LeaseStore {
  constructor(private readonly dataSource: DataSource) {}

  async insert(name: string, holder: string, expiresAt: Date): Promise<boolean> {
    try {
      await this.dataSource.getRepository(SchedulerLeaseEntity).insert({ name, holder, expiresAt });
      return true;
    } catch (error) {
      if (isUniqueViolation(error)) return false;
      throw error;
    }
  }

  async takeOver(name: string, holder: string, expiresAt: Date, now: Date): Promise<boolean> {
    const result = await this.dataSource
      .createQueryBuilder()
      .update(SchedulerLeaseEntity)
      .set({ holder, expiresAt })
      .where('name = :name AND (holder = :holder OR expires_at < :now)', { name, holder, now })
      .execute();
    return result.affected === 1;
  }

  async remove(name: string, holder: string): Promise<void> {
    await this.dataSource.getRepository(SchedulerLeaseEntity).delete({ name, holder });
  }

  async purgeExpired(before: Date): Promise<void> {
    await this.dataSource.getRepository(SchedulerLeaseEntity).delete({ expiresAt: LessThan(before) });
  }
}

/**
 * A lease is a row with an expiry. Whoever holds an unexpired row is the only one that works on that
 * name; when its holder crashes, the row expires and another instance takes it over.
 */
export class Leases {
  constructor(
    private readonly store: LeaseStore,
    readonly holder: string,
    private readonly ttlMs: number,
  ) {}

  async acquire(name: string, now = new Date()): Promise<boolean> {
    const expiresAt = new Date(now.getTime() + this.ttlMs);
    return (await this.store.insert(name, this.holder, expiresAt)) || this.store.takeOver(name, this.holder, expiresAt, now);
  }

  release(name: string): Promise<void> {
    return this.store.remove(name, this.holder);
  }

  purge(now = new Date()): Promise<void> {
    return this.store.purgeExpired(new Date(now.getTime() - 24 * 3600_000));
  }
}

@Injectable()
export class LeaseService extends Leases {
  constructor(@InjectDataSource() dataSource: DataSource, config: ConfigService<Env, true>) {
    super(new TypeOrmLeaseStore(dataSource), newId(), config.get('SCHEDULER_LEASE_SECONDS', { infer: true }) * 1000);
  }
}
