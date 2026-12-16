import { Logger } from '@nestjs/common';
import { QueryFailedError, type DataSource, type Repository } from 'typeorm';
import type { SettingsService } from '../settings/settings.service.js';
import { AuditRetentionService, effectiveRetentionDays, PURGE_BATCH, PURGE_MAX_BATCHES } from './audit-retention.service.js';
import type { AuditService } from './audit.service.js';
import type { AuditTrailEntity } from './entities/audit-trail.entity.js';
import type { RequestAuditService } from './request-audit.service.js';

const NOW = new Date('2026-12-15T00:00:00.000Z');
const day = (n: number) => new Date(NOW.getTime() - n * 24 * 60 * 60 * 1000);

function setup(retention: { auditTrailDays: number; auditLogsDays: number }, options: { leaseHeld?: boolean; backlog?: number } = {}) {
  const backlog = { trail: options.backlog ?? 2, events: 0 };
  const wheres: { sql: string; params: Record<string, unknown> }[] = [];
  const deleted: string[][] = [];
  const queryBuilder = () => {
    const where = { sql: '', params: {} as Record<string, unknown> };
    wheres.push(where);
    const qb = {
      select: () => qb,
      where: (sql: string, params: Record<string, unknown>) => ((where.sql += sql), Object.assign(where.params, params), qb),
      andWhere: (sql: string, params: Record<string, unknown>) => ((where.sql += ` AND ${sql}`), Object.assign(where.params, params), qb),
      orderBy: () => qb,
      take: () => qb,
      getMany: async () => {
        const kind = where.sql.includes('NOT (') ? 'events' : 'trail';
        const n = Math.min(backlog[kind], PURGE_BATCH);
        backlog[kind] -= n;
        return Array.from({ length: n }, (_, i) => ({ id: `${kind}-${i}` }));
      },
    };
    return qb;
  };
  const trail = {
    createQueryBuilder: vi.fn(queryBuilder),
    delete: vi.fn(async (ids: string[]) => (deleted.push(ids), { affected: ids.length, raw: [] })),
  };
  const settings = { retention: vi.fn(async () => retention) };
  const requestLogs = { purgeExpired: vi.fn(async () => 7) };
  const audit = { record: vi.fn(async () => undefined) };
  // Leases insert a row, or take an expired one over: a held lease is a unique violation then an update that touches nothing.
  const leaseRepository = {
    insert: vi.fn(async () => {
      if (options.leaseHeld) throw new QueryFailedError('INSERT', [], Object.assign(new Error('duplicate key'), { code: '23505' }));
    }),
    delete: vi.fn(async () => ({ affected: 1 })),
  };
  const dataSource = {
    getRepository: () => leaseRepository,
    createQueryBuilder: () => ({ update: () => ({ set: () => ({ where: () => ({ execute: async () => ({ affected: 0 }) }) }) }) }),
  };
  const service = new AuditRetentionService(
    trail as unknown as Repository<AuditTrailEntity>,
    dataSource as unknown as DataSource,
    settings as unknown as SettingsService,
    requestLogs as unknown as RequestAuditService,
    audit as unknown as AuditService,
  );
  return { service, trail, settings, requestLogs, audit, wheres, deleted, leaseRepository };
}

describe('effectiveRetentionDays', () => {
  it('keeps forever for 0 and never goes under 90 days', () => {
    expect(effectiveRetentionDays(0)).toBeNull();
    expect(effectiveRetentionDays(-5)).toBeNull();
    expect(effectiveRetentionDays(Number.NaN)).toBeNull();
    expect(effectiveRetentionDays(1)).toBe(90);
    expect(effectiveRetentionDays(30)).toBe(90);
    expect(effectiveRetentionDays(90)).toBe(90);
    expect(effectiveRetentionDays(365)).toBe(365);
  });
});

describe('AuditRetentionService', () => {
  beforeEach(() => void vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined));
  afterEach(() => vi.restoreAllMocks());

  it('reads the current setting on every run and purges each kind by its own period', async () => {
    const { service, settings, requestLogs, wheres } = setup({ auditTrailDays: 365, auditLogsDays: 120 });
    await service.purge(NOW);
    await service.purge(NOW);
    expect(settings.retention).toHaveBeenCalledTimes(2);
    const cutoffs = wheres.filter((w) => w.params.cutoff).map((w) => (w.params.cutoff as Date).toISOString());
    expect(cutoffs).toContain(day(365).toISOString());
    expect(cutoffs).toContain(day(120).toISOString());
    expect(requestLogs.purgeExpired).toHaveBeenCalledWith(NOW, 120);
  });

  it('never deletes anything newer than 90 days, whatever is configured', async () => {
    const { service, wheres, requestLogs } = setup({ auditTrailDays: 7, auditLogsDays: 1 });
    await service.purge(NOW);
    for (const where of wheres.filter((w) => w.params.cutoff)) expect((where.params.cutoff as Date).getTime()).toBeLessThanOrEqual(day(90).getTime());
    expect(requestLogs.purgeExpired).toHaveBeenCalledWith(NOW, 90);
  });

  it('deletes nothing when kept forever', async () => {
    const { service, trail, requestLogs } = setup({ auditTrailDays: 0, auditLogsDays: 0 });
    await expect(service.purge(NOW)).resolves.toEqual({ trail: 0, events: 0, logs: 0 });
    expect(trail.createQueryBuilder).not.toHaveBeenCalled();
    expect(trail.delete).not.toHaveBeenCalled();
    expect(requestLogs.purgeExpired).not.toHaveBeenCalled();
  });

  it('keeps one kind forever while purging the other', async () => {
    const { service, requestLogs } = setup({ auditTrailDays: 0, auditLogsDays: 90 });
    const result = await service.purge(NOW);
    expect(result.trail).toBe(0);
    expect(requestLogs.purgeExpired).toHaveBeenCalled();
  });

  it('separates changes (the audit trail) from security events (audit logs)', async () => {
    const { service, wheres } = setup({ auditTrailDays: 365, auditLogsDays: 90 });
    await service.purge(NOW);
    const sql = wheres.map((w) => w.sql);
    expect(sql.some((s) => s.includes('NOT (') )).toBe(true);
    expect(sql.some((s) => !s.includes('NOT (') && s.includes('LIKE'))).toBe(true);
  });

  it('deletes in batches of at most one thousand and stops at the backlog', async () => {
    const { service, deleted } = setup({ auditTrailDays: 365, auditLogsDays: 0 }, { backlog: 2_500 });
    const result = await service.purge(NOW);
    expect(result.trail).toBe(2_500);
    expect(deleted.map((ids) => ids.length)).toEqual([1_000, 1_000, 500]);
  });

  it('bounds one run so a huge backlog cannot hold the lease for ever', async () => {
    const { service, deleted } = setup({ auditTrailDays: 365, auditLogsDays: 0 }, { backlog: (PURGE_MAX_BATCHES + 20) * PURGE_BATCH });
    const result = await service.purge(NOW);
    expect(deleted).toHaveLength(PURGE_MAX_BATCHES);
    expect(result.trail).toBe(PURGE_MAX_BATCHES * PURGE_BATCH);
  });

  it('runs on one instance at a time: an instance that does not hold the lease does nothing', async () => {
    const { service, settings, trail } = setup({ auditTrailDays: 365, auditLogsDays: 90 }, { leaseHeld: true });
    await expect(service.run(NOW)).resolves.toBeNull();
    expect(settings.retention).not.toHaveBeenCalled();
    expect(trail.delete).not.toHaveBeenCalled();
  });

  it('gives the lease back and records what it deleted', async () => {
    const { service, audit, leaseRepository } = setup({ auditTrailDays: 365, auditLogsDays: 90 }, { backlog: 3 });
    const result = await service.run(NOW);
    expect(result).toMatchObject({ trail: 3 });
    expect(leaseRepository.delete).toHaveBeenCalledWith({ name: 'audit-retention', holder: expect.any(String) });
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'audit:retention-purge', details: expect.objectContaining({ trail: 3 }) }));
  });

  it('records nothing when nothing was deleted', async () => {
    const { service, audit } = setup({ auditTrailDays: 365, auditLogsDays: 90 }, { backlog: 0 });
    await service.run(NOW);
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('logs and gives the lease back when the purge fails', async () => {
    const { service, settings, leaseRepository } = setup({ auditTrailDays: 365, auditLogsDays: 90 });
    settings.retention.mockRejectedValueOnce(new Error('db down'));
    await expect(service.run(NOW)).resolves.toBeNull();
    expect(Logger.prototype.error).toHaveBeenCalled();
    expect(leaseRepository.delete).toHaveBeenCalled();
  });
});
