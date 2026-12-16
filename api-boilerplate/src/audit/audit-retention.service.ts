import { Injectable, Logger, type OnApplicationShutdown, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { type DataSource, type Repository } from 'typeorm';
import { newId } from '../database/columns.js';
import { Leases, TypeOrmLeaseStore } from '../schedule/lease.service.js';
import { SettingsService } from '../settings/settings.service.js';
import { RETENTION_MIN_DAYS } from '../settings/settings.schemas.js';
import { whereTrailClass } from './audit-classes.js';
import { AuditService } from './audit.service.js';
import { AuditTrailEntity } from './entities/audit-trail.entity.js';
import { RequestAuditService } from './request-audit.service.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const RUN_EVERY_MS = 60 * 60 * 1000;
const FIRST_RUN_MS = 60 * 1000;
const LEASE_NAME = 'audit-retention';
const LEASE_MS = 10 * 60 * 1000;
export const PURGE_BATCH = 1_000;
export const PURGE_MAX_BATCHES = 100;

/**
 * The number of days an audit entry is really kept for: never less than 3 months, whatever is configured.
 * `null` means forever (0 in Settings).
 */
export function effectiveRetentionDays(configured: number): number | null {
  if (!Number.isFinite(configured) || configured <= 0) return null;
  return Math.max(Math.floor(configured), RETENTION_MIN_DAYS);
}

export interface PurgeResult {
  /** Changes (the audit trail) deleted. */
  trail: number;
  /** Security events (audit logs) deleted. */
  events: number;
  /** HTTP request logs deleted. */
  logs: number;
}

/**
 * Deletes audit data that is older than the retention set in Settings. It reads the setting every run, deletes in
 * batches, and only one instance works at a time (a lease in the database). The audit trail is never purged
 * below 90 days, whatever the setting or the environment says.
 */
@Injectable()
export class AuditRetentionService implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(AuditRetentionService.name);
  private readonly leases: Leases;
  private firstRun?: NodeJS.Timeout;
  private timer?: NodeJS.Timeout;

  constructor(
    @InjectRepository(AuditTrailEntity) private readonly trail: Repository<AuditTrailEntity>,
    @InjectDataSource() dataSource: DataSource,
    private readonly settings: SettingsService,
    private readonly requestLogs: RequestAuditService,
    private readonly audit: AuditService,
  ) {
    this.leases = new Leases(new TypeOrmLeaseStore(dataSource), newId(), LEASE_MS);
  }

  onModuleInit(): void {
    this.firstRun = setTimeout(() => void this.run(), FIRST_RUN_MS).unref();
    this.timer = setInterval(() => void this.run(), RUN_EVERY_MS).unref();
  }

  onApplicationShutdown(): void {
    clearTimeout(this.firstRun);
    clearInterval(this.timer);
  }

  /** One pass on this instance, if it wins the lease. Never throws. */
  async run(now = new Date()): Promise<PurgeResult | null> {
    try {
      if (!(await this.leases.acquire(LEASE_NAME, now))) return null;
    } catch (error) {
      this.logger.warn(`Could not take the retention lease: ${error instanceof Error ? error.message : 'unknown error'}`);
      return null;
    }
    try {
      const result = await this.purge(now);
      if (result.trail + result.events > 0) {
        await this.audit.record({
          action: 'audit:retention-purge',
          outcome: 'success',
          resourceType: 'settings',
          details: { trail: result.trail, events: result.events, requestLogs: result.logs },
          targetLabel: 'Audit trail',
        });
      }
      return result;
    } catch (error) {
      this.logger.error('Audit retention run failed', error instanceof Error ? error.stack : error);
      return null;
    } finally {
      await this.leases.release(LEASE_NAME).catch(() => undefined);
    }
  }

  /** Deletes what the current setting no longer keeps. */
  async purge(now = new Date()): Promise<PurgeResult> {
    const retention = await this.settings.retention();
    const trailDays = effectiveRetentionDays(retention.auditTrailDays);
    const logDays = effectiveRetentionDays(retention.auditLogsDays);
    const trail = trailDays === null ? 0 : await this.purgeEntries(new Date(now.getTime() - trailDays * DAY_MS), true);
    const events = logDays === null ? 0 : await this.purgeEntries(new Date(now.getTime() - logDays * DAY_MS), false);
    const logs = logDays === null ? 0 : await this.requestLogs.purgeExpired(now, logDays);
    return { trail, events, logs };
  }

  /** Deletes, a batch at a time, the entries of one kind (changes or security events) older than the cutoff. */
  private async purgeEntries(cutoff: Date, inTrail: boolean): Promise<number> {
    let purged = 0;
    for (let batch = 0; batch < PURGE_MAX_BATCHES; batch += 1) {
      const expired = await whereTrailClass(this.trail.createQueryBuilder('t').select('t.id').where('t.createdAt < :cutoff', { cutoff }), 't', inTrail)
        .orderBy('t.createdAt', 'ASC')
        .take(PURGE_BATCH)
        .getMany();
      if (expired.length === 0) break;
      const result = await this.trail.delete(expired.map((row) => row.id));
      purged += result.affected ?? 0;
      if (expired.length < PURGE_BATCH) break;
    }
    return purged;
  }
}
