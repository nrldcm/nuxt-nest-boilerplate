import { Controller, Get, Injectable, NotFoundException, Param, Query } from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { InjectRepository } from '@nestjs/typeorm';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Repository, SelectQueryBuilder } from 'typeorm';
import { z } from 'zod';
import { AccessControlService, type AccessScope } from '../access-control/access-control.service.js';
import { RequirePermission } from '../access-control/access.policy.js';
import { HTTP_METHODS } from '../access-control/attributes.js';
import type { AuthUser } from '../auth/auth-user.js';
import { ApiCommonErrors, ApiNotFound } from '../common/http/error-response.js';
import { pageSchema, paginationQuerySchema, toPage, uuidSchema } from '../common/http/pagination.js';
import { isoDate } from '../common/validation.js';
import { ReadReplica } from '../database/read-replica.js';
import { escapeLike } from '../database/sql.js';
import { SettingsService } from '../settings/settings.service.js';
import { AuditLogEntity } from './entities/audit-log.entity.js';

const STATUS_CLASSES = ['1xx', '2xx', '3xx', '4xx', '5xx'] as const;
const DAY_MS = 24 * 60 * 60 * 1000;

const timeRangeSchema = z.object({
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
});

export const listAuditLogsQuerySchema = paginationQuerySchema.extend({
  ...timeRangeSchema.shape,
  userId: uuidSchema.optional(),
  method: z.enum(HTTP_METHODS).optional(),
  statusCode: z.coerce.number().int().min(100).max(599).optional(),
  statusClass: z.enum(STATUS_CLASSES).optional(),
  path: z.string().trim().min(1).max(200).optional().describe('Matches paths starting with this value'),
  route: z.string().trim().max(255).optional().describe('Exact route pattern, e.g. /api/v1/users/:id'),
  ip: z.string().trim().max(64).optional(),
  requestId: z.string().trim().max(64).optional(),
  minDurationMs: z.coerce.number().int().min(0).optional(),
});
type ListAuditLogsQuery = z.infer<typeof listAuditLogsQuerySchema>;

export const auditLogsSummaryQuerySchema = z.strictObject({
  ...timeRangeSchema.shape,
  userId: uuidSchema.optional(),
});
type AuditLogsSummaryQuery = z.infer<typeof auditLogsSummaryQuerySchema>;

export const auditLogSchema = z
  .object({
    id: z.string(),
    requestId: z.string(),
    method: z.string(),
    path: z.string(),
    route: z.string().nullable().describe('Matched route pattern; null when no route matched'),
    statusCode: z.number().int(),
    durationMs: z.number().int(),
    ip: z.string(),
    userId: z.string().nullable(),
    userAgent: z.string().nullable(),
    origin: z.string().nullable(),
    referer: z.string().nullable(),
    requestBytes: z.number().int().nullable(),
    responseBytes: z.number().int().nullable(),
    query: z.record(z.string(), z.string()).nullable().describe('Query string; sensitive keys are redacted'),
    headers: z.record(z.string(), z.string()).nullable().describe('Request headers; credentials and cookies are redacted'),
    createdAt: isoDate,
  })
  .meta({ id: 'AuditLog' });

const auditLogPageSchema = pageSchema(auditLogSchema, 'AuditLogPage');

const countSchema = z.object({ key: z.string(), count: z.number().int() });

export const auditLogsSummarySchema = z
  .object({
    from: isoDate,
    to: isoDate,
    total: z.number().int(),
    errorRate: z.number().describe('Share of 5xx responses, 0-1'),
    averageDurationMs: z.number(),
    maxDurationMs: z.number().int(),
    byStatusClass: z.array(countSchema),
    byStatusCode: z.array(countSchema),
    byMethod: z.array(countSchema),
    topRoutes: z.array(
      z.object({ method: z.string(), route: z.string(), count: z.number().int(), averageDurationMs: z.number() }),
    ),
  })
  .meta({ id: 'AuditLogsSummary' });

function toEntry(row: AuditLogEntity) {
  return { ...row, createdAt: row.createdAt.toISOString() };
}

function sortedCounts(counts: Map<string, number>) {
  return [...counts].map(([key, count]) => ({ key, count })).sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));
}

@Injectable()
export class AuditLogsQueryService {
  constructor(
    @InjectRepository(AuditLogEntity) private readonly logs: Repository<AuditLogEntity>,
    private readonly access: AccessControlService,
    private readonly replica: ReadReplica,
  ) {}

  private async visible(actor: AuthUser): Promise<SelectQueryBuilder<AuditLogEntity>> {
    const scope = await this.access.scope(actor, 'audit-logs:read');
    return this.access.applyScope(this.logs.createQueryBuilder('l'), 'l', 'audit-logs', scope);
  }

  async list(actor: AuthUser, query: ListAuditLogsQuery) {
    const scope = await this.access.scope(actor, 'audit-logs:read');
    const [rows, total] = await this.replica.run((manager) => this.search(manager.getRepository(AuditLogEntity), scope, query));
    return toPage(rows.map(toEntry), total, query);
  }

  private async search(logs: Repository<AuditLogEntity>, scope: AccessScope, query: ListAuditLogsQuery) {
    const qb = this.access.applyScope(logs.createQueryBuilder('l'), 'l', 'audit-logs', scope);
    if (query.from) qb.andWhere('l.createdAt >= :from', { from: new Date(query.from) });
    if (query.to) qb.andWhere('l.createdAt <= :to', { to: new Date(query.to) });
    if (query.userId) qb.andWhere('l.userId = :userId', { userId: query.userId });
    if (query.method) qb.andWhere('l.method = :method', { method: query.method });
    if (query.statusCode) qb.andWhere('l.statusCode = :statusCode', { statusCode: query.statusCode });
    if (query.statusClass) {
      const low = Number(query.statusClass[0]) * 100;
      qb.andWhere('l.statusCode >= :statusLow AND l.statusCode < :statusHigh', { statusLow: low, statusHigh: low + 100 });
    }
    if (query.path) qb.andWhere("l.path LIKE :path ESCAPE '!'", { path: `${escapeLike(query.path)}%` });
    if (query.route) qb.andWhere('l.route = :route', { route: query.route });
    if (query.ip) qb.andWhere('l.ip = :ip', { ip: query.ip });
    if (query.requestId) qb.andWhere('l.requestId = :requestId', { requestId: query.requestId });
    if (query.minDurationMs !== undefined) qb.andWhere('l.durationMs >= :minDuration', { minDuration: query.minDurationMs });
    return qb
      .orderBy('l.createdAt', 'DESC')
      .addOrderBy('l.id', 'DESC')
      .skip((query.page - 1) * query.limit)
      .take(query.limit)
      .getManyAndCount();
  }

  async get(actor: AuthUser, id: string) {
    const row = await (await this.visible(actor)).andWhere('l.id = :id', { id }).getOne();
    if (!row) throw new NotFoundException('Audit log entry not found');
    return toEntry(row);
  }

  async summary(actor: AuthUser, query: AuditLogsSummaryQuery) {
    const to = query.to ? new Date(query.to) : new Date();
    const from = query.from ? new Date(query.from) : new Date(to.getTime() - DAY_MS);
    const scope = await this.access.scope(actor, 'audit-logs:read');

    return this.replica.run((manager) => this.summarize(manager.getRepository(AuditLogEntity), scope, query, from, to));
  }

  private async summarize(logs: Repository<AuditLogEntity>, scope: AccessScope, query: AuditLogsSummaryQuery, from: Date, to: Date) {
    const base = () => {
      const qb = this.access.applyScope(logs.createQueryBuilder('l'), 'l', 'audit-logs', scope);
      qb.andWhere('l.createdAt >= :from AND l.createdAt <= :to', { from, to });
      if (query.userId) qb.andWhere('l.userId = :userId', { userId: query.userId });
      return qb;
    };

    const buckets = await base()
      .select('l.method', 'method')
      .addSelect('l.statusCode', 'status')
      .addSelect('COUNT(*)', 'hits')
      .addSelect('SUM(l.durationMs * 1.0)', 'duration')
      .addSelect('MAX(l.durationMs)', 'max')
      .groupBy('l.method')
      .addGroupBy('l.statusCode')
      .getRawMany<{ method: string; status: string | number; hits: string | number; duration: string | number; max: string | number }>();
    const routes = await base()
      .select('l.method', 'method')
      .addSelect('l.route', 'route')
      .addSelect('COUNT(*)', 'hits')
      .addSelect('AVG(l.durationMs * 1.0)', 'average')
      .andWhere('l.route IS NOT NULL')
      .groupBy('l.method')
      .addGroupBy('l.route')
      .orderBy('COUNT(*)', 'DESC')
      .limit(10)
      .getRawMany<{ method: string; route: string; hits: string | number; average: string | number }>();

    let total = 0;
    let totalDuration = 0;
    let maxDuration = 0;
    const byStatusCode = new Map<string, number>();
    const byStatusClass = new Map<string, number>();
    const byMethod = new Map<string, number>();
    for (const row of buckets) {
      const hits = Number(row.hits);
      total += hits;
      totalDuration += Number(row.duration);
      maxDuration = Math.max(maxDuration, Number(row.max));
      const status = String(Number(row.status));
      byStatusCode.set(status, (byStatusCode.get(status) ?? 0) + hits);
      const statusClass = `${Math.floor(Number(row.status) / 100)}xx`;
      byStatusClass.set(statusClass, (byStatusClass.get(statusClass) ?? 0) + hits);
      byMethod.set(row.method, (byMethod.get(row.method) ?? 0) + hits);
    }
    const errors = byStatusClass.get('5xx') ?? 0;

    return {
      from: from.toISOString(),
      to: to.toISOString(),
      total,
      errorRate: total === 0 ? 0 : errors / total,
      averageDurationMs: total === 0 ? 0 : Math.round((totalDuration / total) * 100) / 100,
      maxDurationMs: maxDuration,
      byStatusClass: sortedCounts(byStatusClass),
      byStatusCode: sortedCounts(byStatusCode),
      byMethod: sortedCounts(byMethod),
      topRoutes: routes.map((row) => ({
        method: row.method,
        route: row.route,
        count: Number(row.hits),
        averageDurationMs: Math.round(Number(row.average) * 100) / 100,
      })),
    };
  }
}

@ApiTags('Audit logs')
@ApiCommonErrors()
@Controller('audit-logs')
export class AuditLogsController {
  constructor(
    private readonly logs: AuditLogsQueryService,
    private readonly settings: SettingsService,
  ) {}

  @Get('retention')
  @RequirePermission('audit-logs:read')
  @ApiOperation({ summary: 'How long request logs are kept', description: 'Days before a request log is deleted automatically; 0 keeps them forever. Set in Settings.' })
  @ApiOkResponse({ standardSchema: z.object({ days: z.number().int() }).meta({ id: 'RequestLogRetention' }) })
  async retention() {
    return { days: (await this.settings.retention()).auditLogsDays };
  }

  @Get()
  @RequirePermission('audit-logs:read')
  @ApiOperation({
    summary: 'Search HTTP request logs',
    description: 'Every request the API answered: method, path, status, duration, IP, user and redacted headers. Newest first.',
  })
  @ApiOkResponse({ standardSchema: auditLogPageSchema })
  list(@CurrentUser() actor: AuthUser, @Query({ schema: listAuditLogsQuerySchema }) query: ListAuditLogsQuery) {
    return this.logs.list(actor, query);
  }

  @Get('summary')
  @RequirePermission('audit-logs:read')
  @ApiOperation({
    summary: 'Summarize HTTP request logs',
    description: 'Totals by status and method, latency and the busiest routes. Defaults to the last 24 hours.',
  })
  @ApiOkResponse({ standardSchema: auditLogsSummarySchema })
  summary(@CurrentUser() actor: AuthUser, @Query({ schema: auditLogsSummaryQuerySchema }) query: AuditLogsSummaryQuery) {
    return this.logs.summary(actor, query);
  }

  @Get(':id')
  @RequirePermission('audit-logs:read')
  @ApiOperation({ summary: 'Get an HTTP request log entry' })
  @ApiOkResponse({ standardSchema: auditLogSchema })
  @ApiNotFound('Audit log entry')
  get(@CurrentUser() actor: AuthUser, @Param('id', { schema: uuidSchema }) id: string) {
    return this.logs.get(actor, id);
  }
}
