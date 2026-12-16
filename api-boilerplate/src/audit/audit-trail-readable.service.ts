import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, type EntityManager, type Repository } from 'typeorm';
import { z } from 'zod';
import { AccessControlService, type AccessScope } from '../access-control/access-control.service.js';
import type { AuthUser } from '../auth/auth-user.js';
import { paginationQuerySchema, toPage, uuidSchema } from '../common/http/pagination.js';
import { isoDate } from '../common/validation.js';
import { ReadReplica } from '../database/read-replica.js';
import { escapeLike } from '../database/sql.js';
import { SettingsService } from '../settings/settings.service.js';
import { UserEntity } from '../users/entities/user.entity.js';
import { personLabel } from './audit-changes.js';
import { whereTrailClass } from './audit-classes.js';
import { filterOptions, toTrailEntry, trailOf, type KnownPeople } from './audit-trail-view.js';
import { AuditTrailEntity } from './entities/audit-trail.entity.js';

const OUTCOMES = ['success', 'denied', 'failure'] as const;
const MAX_PEOPLE = 50;

export const listReadableTrailQuerySchema = paginationQuerySchema.extend({
  person: z.string().trim().min(2).max(100).optional().describe('Part of a name or email: entries where this person did something or was the one it was done to'),
  personId: uuidSchema.optional().describe('Entries where this person did something or was the one it was done to'),
  type: z.string().trim().max(50).optional().describe('The kind of thing: users, roles, policies, settings, sso-clients or system'),
  action: z.string().trim().max(100).optional(),
  outcome: z.enum(OUTCOMES).optional(),
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
});
export type ListReadableTrailQuery = z.infer<typeof listReadableTrailQuerySchema>;

const changeSchema = z.object({
  field: z.string(),
  label: z.string().meta({ example: 'Department' }),
  from: z.string().nullable().describe('Plain text; null when the field was empty'),
  to: z.string().nullable(),
  secret: z.boolean().describe('A secret changed: the values are never shown'),
});

export const readableTrailEntrySchema = z
  .object({
    id: z.string(),
    summary: z.string().meta({ example: "Juan Dela Cruz updated Maria Santos's account: Department Sales → Marketing" }),
    action: z.string().meta({ example: 'users:update' }),
    actionLabel: z.string().meta({ example: 'Account updated' }),
    actor: z.object({ id: z.string().nullable(), name: z.string() }),
    target: z.object({ type: z.string(), typeLabel: z.string(), id: z.string().nullable(), label: z.string() }).nullable(),
    changes: z.array(changeSchema),
    at: isoDate,
    ip: z.string().nullable(),
    device: z.string().nullable().meta({ example: 'Chrome on Windows' }),
    outcome: z.enum(OUTCOMES),
  })
  .meta({ id: 'AuditTrailChange' });

export const trailFilterOptionsSchema = z
  .object({
    types: z.array(z.object({ value: z.string(), label: z.string() })),
    actions: z.array(z.object({ value: z.string(), label: z.string(), type: z.string() })),
    retention: z.object({ auditTrailDays: z.number().int(), auditLogsDays: z.number().int() }).describe('Days each kind of entry is kept; 0 keeps it forever'),
  })
  .meta({ id: 'AuditTrailFilters' });

const looksLikeId = (value: string | null): value is string => !!value && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);

/** The audit trail as people read it: sentences, who and what, and the before and after of every change. */
@Injectable()
export class ReadableTrailService {
  constructor(
    @InjectRepository(AuditTrailEntity) private readonly trail: Repository<AuditTrailEntity>,
    private readonly access: AccessControlService,
    private readonly replica: ReadReplica,
    private readonly settings: SettingsService,
  ) {}

  /** The filter choices, and how long entries are kept, so the page can say so. */
  async filters() {
    return { ...filterOptions(), retention: await this.settings.retention() };
  }

  async list(actor: AuthUser, query: ListReadableTrailQuery) {
    const scope = await this.access.scope(actor, 'audit-trail:read');
    return this.replica.run(async (manager) => {
      const [rows, total] = await this.search(manager, scope, query);
      const people = await this.people(manager, rows);
      return toPage(
        rows.map((row) => toTrailEntry(row, people)),
        total,
        query,
      );
    });
  }

  private async personIds(manager: EntityManager, query: ListReadableTrailQuery): Promise<string[] | null> {
    if (!query.person && !query.personId) return null;
    const ids = new Set<string>(query.personId ? [query.personId] : []);
    if (query.person) {
      const users = manager.getRepository(UserEntity).createQueryBuilder('u').withDeleted().select(['u.id']);
      query.person
        .toLowerCase()
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 4)
        .forEach((word, i) => {
          users.andWhere(
            `(LOWER(u.email) LIKE :w${i} ESCAPE '!' OR LOWER(u.firstName) LIKE :w${i} ESCAPE '!' OR LOWER(u.lastName) LIKE :w${i} ESCAPE '!')`,
            { [`w${i}`]: `%${escapeLike(word)}%` },
          );
        });
      for (const user of await users.take(MAX_PEOPLE).getMany()) ids.add(user.id);
      if (query.personId) ids.add(query.personId);
    }
    return [...ids];
  }

  private async search(manager: EntityManager, scope: AccessScope, query: ListReadableTrailQuery) {
    const qb = this.access.applyScope(manager.getRepository(AuditTrailEntity).createQueryBuilder('t'), 't', 'audit-trail', scope);
    whereTrailClass(qb, 't', true);
    const people = await this.personIds(manager, query);
    if (people) {
      if (people.length === 0) qb.andWhere('1 = 0');
      else qb.andWhere("(t.actorId IN (:...people) OR (t.resourceType = 'users' AND t.resourceId IN (:...people)))", { people });
    }
    if (query.type) qb.andWhere('t.resourceType = :type', { type: query.type });
    if (query.action) qb.andWhere('t.action = :action', { action: query.action });
    if (query.outcome) qb.andWhere('t.outcome = :outcome', { outcome: query.outcome });
    if (query.from) qb.andWhere('t.createdAt >= :from', { from: new Date(query.from) });
    if (query.to) qb.andWhere('t.createdAt <= :to', { to: new Date(query.to) });
    return qb
      .orderBy('t.createdAt', 'DESC')
      .addOrderBy('t.id', 'DESC')
      .skip((query.page - 1) * query.limit)
      .take(query.limit)
      .getManyAndCount();
  }

  /** Current names, only for the entries that did not keep their own (written before names were kept). */
  private async people(manager: EntityManager, rows: AuditTrailEntity[]): Promise<KnownPeople> {
    const wanted = new Set<string>();
    for (const row of rows) {
      const trail = trailOf(row.details);
      if (row.actorId && !trail.actor) wanted.add(row.actorId);
      if (row.resourceType === 'users' && looksLikeId(row.resourceId) && !trail.target) wanted.add(row.resourceId);
    }
    const labels = new Map<string, string>();
    if (wanted.size > 0) {
      const users = await manager.getRepository(UserEntity).find({ where: { id: In([...wanted]) }, withDeleted: true, select: { id: true, firstName: true, lastName: true, email: true } });
      for (const user of users) labels.set(user.id, personLabel(user));
    }
    return { labels };
  }
}
