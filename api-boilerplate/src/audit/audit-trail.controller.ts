import { Controller, Get, Injectable, NotFoundException, Param, Query } from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { InjectRepository } from '@nestjs/typeorm';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Repository } from 'typeorm';
import { z } from 'zod';
import { AccessControlService, type AccessScope } from '../access-control/access-control.service.js';
import { RequirePermission } from '../access-control/access.policy.js';
import type { AuthUser } from '../auth/auth-user.js';
import { ApiCommonErrors, ApiNotFound } from '../common/http/error-response.js';
import { pageSchema, paginationQuerySchema, toPage, uuidSchema } from '../common/http/pagination.js';
import { isoDate } from '../common/validation.js';
import { ReadReplica } from '../database/read-replica.js';
import { listReadableTrailQuerySchema, ReadableTrailService, readableTrailEntrySchema, trailFilterOptionsSchema, type ListReadableTrailQuery } from './audit-trail-readable.service.js';
import { AuditTrailEntity } from './entities/audit-trail.entity.js';

const OUTCOMES = ['success', 'denied', 'failure'] as const;

export const listAuditTrailQuerySchema = paginationQuerySchema.extend({
  actorId: uuidSchema.optional(),
  action: z.string().trim().max(100).optional(),
  resourceType: z.string().trim().max(50).optional(),
  resourceId: z.string().trim().max(100).optional(),
  outcome: z.enum(OUTCOMES).optional(),
  requestId: z.string().trim().max(64).optional(),
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
});
type ListAuditTrailQuery = z.infer<typeof listAuditTrailQuerySchema>;

export const auditTrailEntrySchema = z
  .object({
    id: z.string(),
    actorId: z.string().nullable(),
    action: z.string().meta({ example: 'users:update' }),
    resourceType: z.string().nullable(),
    resourceId: z.string().nullable(),
    outcome: z.enum(OUTCOMES),
    ip: z.string().nullable(),
    userAgent: z.string().nullable(),
    requestId: z.string().nullable().describe('Joins with the HTTP audit log'),
    details: z.record(z.string(), z.unknown()).nullable().describe('Before/after values and context; secrets are redacted'),
    createdAt: isoDate,
  })
  .meta({ id: 'AuditTrailEntry' });

const auditTrailPageSchema = pageSchema(auditTrailEntrySchema, 'AuditTrailPage');
const readableTrailPageSchema = pageSchema(readableTrailEntrySchema, 'AuditTrailChangesPage');

function toEntry(row: AuditTrailEntity) {
  return { ...row, createdAt: row.createdAt.toISOString() };
}

@Injectable()
export class AuditTrailQueryService {
  constructor(
    @InjectRepository(AuditTrailEntity) private readonly trail: Repository<AuditTrailEntity>,
    private readonly access: AccessControlService,
    private readonly replica: ReadReplica,
  ) {}

  private async visible(actor: AuthUser) {
    const scope = await this.access.scope(actor, 'audit-trail:read');
    return this.access.applyScope(this.trail.createQueryBuilder('t'), 't', 'audit-trail', scope);
  }

  async list(actor: AuthUser, query: ListAuditTrailQuery) {
    const scope = await this.access.scope(actor, 'audit-trail:read');
    const [rows, total] = await this.replica.run((manager) => this.search(manager.getRepository(AuditTrailEntity), scope, query));
    return toPage(rows.map(toEntry), total, query);
  }

  private async search(trail: Repository<AuditTrailEntity>, scope: AccessScope, query: ListAuditTrailQuery) {
    const qb = this.access.applyScope(trail.createQueryBuilder('t'), 't', 'audit-trail', scope);
    if (query.actorId) qb.andWhere('t.actorId = :actorId', { actorId: query.actorId });
    if (query.action) qb.andWhere('t.action = :action', { action: query.action });
    if (query.resourceType) qb.andWhere('t.resourceType = :resourceType', { resourceType: query.resourceType });
    if (query.resourceId) qb.andWhere('t.resourceId = :resourceId', { resourceId: query.resourceId });
    if (query.outcome) qb.andWhere('t.outcome = :outcome', { outcome: query.outcome });
    if (query.requestId) qb.andWhere('t.requestId = :requestId', { requestId: query.requestId });
    if (query.from) qb.andWhere('t.createdAt >= :from', { from: new Date(query.from) });
    if (query.to) qb.andWhere('t.createdAt <= :to', { to: new Date(query.to) });
    return qb
      .orderBy('t.createdAt', 'DESC')
      .addOrderBy('t.id', 'DESC')
      .skip((query.page - 1) * query.limit)
      .take(query.limit)
      .getManyAndCount();
  }

  async get(actor: AuthUser, id: string) {
    const row = await (await this.visible(actor)).andWhere('t.id = :id', { id }).getOne();
    if (!row) throw new NotFoundException('Audit trail entry not found');
    return toEntry(row);
  }
}

@ApiTags('Audit trail')
@ApiCommonErrors()
@Controller('audit-trail')
export class AuditTrailController {
  constructor(
    private readonly trail: AuditTrailQueryService,
    private readonly readable: ReadableTrailService,
  ) {}

  @Get('changes')
  @RequirePermission('audit-trail:read')
  @ApiOperation({
    summary: 'The audit trail in plain words',
    description:
      'Who changed what, when and from where, as one sentence per entry with the before and after of every changed field. ' +
      'Filter by person (actor or target), kind of thing, action, outcome and date. Newest first.',
  })
  @ApiOkResponse({ standardSchema: readableTrailPageSchema })
  changes(@CurrentUser() actor: AuthUser, @Query({ schema: listReadableTrailQuerySchema }) query: ListReadableTrailQuery) {
    return this.readable.list(actor, query);
  }

  @Get('filters')
  @RequirePermission('audit-trail:read')
  @ApiOperation({ summary: 'What the audit trail can be filtered by', description: 'The kinds of thing and the actions, with plain labels.' })
  @ApiOkResponse({ standardSchema: trailFilterOptionsSchema })
  filters() {
    return this.readable.filters();
  }

  @Get()
  @RequirePermission('audit-trail:read')
  @ApiOperation({
    summary: 'Search the audit trail',
    description: 'Who changed what: user, role and policy changes, sign-ins and security events. Newest first.',
  })
  @ApiOkResponse({ standardSchema: auditTrailPageSchema })
  list(@CurrentUser() actor: AuthUser, @Query({ schema: listAuditTrailQuerySchema }) query: ListAuditTrailQuery) {
    return this.trail.list(actor, query);
  }

  @Get(':id')
  @RequirePermission('audit-trail:read')
  @ApiOperation({ summary: 'Get an audit trail entry' })
  @ApiOkResponse({ standardSchema: auditTrailEntrySchema })
  @ApiNotFound('Audit trail entry')
  get(@CurrentUser() actor: AuthUser, @Param('id', { schema: uuidSchema }) id: string) {
    return this.trail.get(actor, id);
  }
}
