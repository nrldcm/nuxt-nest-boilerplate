import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ModuleRef } from '@nestjs/core';
import { InjectDataSource } from '@nestjs/typeorm';
import { Between, In, LessThan, MoreThanOrEqual, type DataSource, type FindOptionsWhere } from 'typeorm';
import { AccessControlService } from '../access-control/access-control.service.js';
import type { Action } from '../access-control/permissions.js';
import { change, diffFields } from '../audit/audit-changes.js';
import { AuditService } from '../audit/audit.service.js';
import type { AuthUser } from '../auth/auth-user.js';
import { ApiException } from '../common/http/api-exception.js';
import { toPage } from '../common/http/pagination.js';
import type { Env } from '../config/env.js';
import { newId } from '../database/columns.js';
import { RoleEntity } from '../roles/entities/role.entity.js';
import { UserEntity } from '../users/entities/user.entity.js';
import { ConfigAdminService } from '../system/config-admin.service.js';
import { RuntimeConfigService } from '../system/runtime-config.service.js';
import { renderBanner, renderChannels, renderNotice, type NoticeKind } from './activity-messages.js';
import { ActivityExecutor } from './activity-executor.js';
import { changedFields, draftFromInput, draftWithPatch, type ActivityDraft } from './activity-rules.js';
import { ScheduledActivityEntity, type ActivityStatus } from './entities/scheduled-activity.entity.js';
import { contextOf, NoticeService } from './notice.service.js';
import { noticeKey } from './schedule-plan.js';
import { ScheduleSchema } from './schedule-schema.js';
import type { ActivityDto, CreateActivityInput, ListActivitiesQuery, UpdateActivityInput } from './schedule.schemas.js';
import { UpcomingService } from './upcoming.service.js';

type Actor = AuthUser;

const REQUIRED_PERMISSION: Partial<Record<string, Action>> = { restart: 'system:restart', config_change: 'system:config:write' };
const NEEDS_APPROVAL = new Set(['restart', 'config_change']);

const toDraft = (row: ScheduledActivityEntity): ActivityDraft => ({
  type: row.type,
  title: row.title,
  startsAt: row.startsAt,
  endsAt: row.endsAt,
  timezone: row.timezone,
  payload: row.payload,
  audience: row.audience,
  impact: row.impact,
  affected: row.affected,
  message: row.message,
  channels: row.channels,
  reminders: row.reminders,
});

@Injectable()
export class ActivitiesService {
  private readonly logger = new Logger(ActivitiesService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly audit: AuditService,
    private readonly notices: NoticeService,
    private readonly runtime: RuntimeConfigService,
    private readonly access: AccessControlService,
    private readonly executor: ActivityExecutor,
    private readonly upcoming: UpcomingService,
    private readonly schema: ScheduleSchema,
    private readonly moduleRef: ModuleRef,
    private readonly config: ConfigService<Env, true>,
  ) {}

  private async ready(): Promise<void> {
    if (!(await this.schema.ready())) throw new ApiException(503, 'schedule_unavailable', 'Scheduled activities are not set up on this server yet');
  }

  async create(actor: Actor, input: CreateActivityInput, now = new Date()): Promise<ActivityDto> {
    await this.ready();
    await this.assertAllowed(actor, input.type);
    const draft = draftFromInput(input, this.runtime.scheduleTimeZone(), now);
    await this.assertRelations(draft);
    const requiresApproval = this.requiresApproval(draft.type);
    const row = Object.assign(new ScheduledActivityEntity(), {
      id: newId(),
      ...draft,
      status: 'scheduled' as ActivityStatus,
      createdById: actor.id,
      requiresApproval,
      approvedById: null,
      approvedAt: null,
      cancelledReason: null,
      revision: 1,
      scheduledAt: now,
      executedAt: null,
      startedAt: null,
      endedAt: null,
      result: null,
    });
    await this.dataSource.transaction(async (manager) => {
      await manager.getRepository(ScheduledActivityEntity).insert(row);
      await this.audit.record({ action: 'system:activity-create', outcome: 'success', actorId: actor.id, resourceType: 'system', resourceId: row.id, details: this.auditDetails(row), targetLabel: row.title, changes: { startsAt: change(null, row.startsAt), endsAt: change(null, row.endsAt), audience: change(null, row.audience), impact: change(null, row.impact) } }, manager);
    });
    this.upcoming.invalidate();
    if (!requiresApproval) this.announce(row, 'scheduled', noticeKey.scheduled());
    return this.dto(await this.find(row.id));
  }

  async update(actor: Actor, id: string, patch: UpdateActivityInput, now = new Date()): Promise<ActivityDto> {
    await this.ready();
    const row = await this.find(id);
    await this.assertAllowed(actor, row.type);
    this.assertScheduled(row);
    const draft = draftWithPatch(toDraft(row), patch, now);
    const fields = changedFields(toDraft(row), draft);
    if (fields.length === 0) throw new ApiException(400, 'no_changes', 'Nothing would change');
    await this.assertRelations(draft);
    const moved = fields.includes('startsAt') || fields.includes('endsAt');
    const reapprove = row.requiresApproval && fields.includes('payload');
    const revision = moved ? row.revision + 1 : row.revision;
    const updated = await this.dataSource.transaction(async (manager) => {
      const claimed = await manager.getRepository(ScheduledActivityEntity).update(
        { id, status: 'scheduled', revision: row.revision },
        { ...draft, revision, ...(moved ? { scheduledAt: now } : {}), ...(reapprove ? { approvedById: null, approvedAt: null } : {}) },
      );
      if (claimed.affected !== 1) throw new ApiException(409, 'activity_changed', 'The activity was changed or started in the meantime. Reload and try again.');
      await this.audit.record({ action: 'system:activity-update', outcome: 'success', actorId: actor.id, resourceType: 'system', resourceId: id, details: { fields, ...this.auditDetails({ ...row, ...draft }) }, targetLabel: row.title, changes: this.fieldChanges(toDraft(row), draft, fields) }, manager);
      return manager.getRepository(ScheduledActivityEntity).findOneByOrFail({ id });
    });
    this.upcoming.invalidate();
    if (moved && (await this.notices.wasAnnounced(id)) && (!updated.requiresApproval || updated.approvedById)) this.announce(updated, 'moved', noticeKey.moved(revision));
    return this.dto(updated);
  }

  async cancel(actor: Actor, id: string, reason: string): Promise<ActivityDto> {
    await this.ready();
    const row = await this.find(id);
    await this.assertAllowed(actor, row.type);
    this.assertScheduled(row);
    const claimed = await this.dataSource.getRepository(ScheduledActivityEntity).update({ id, status: 'scheduled' }, { status: 'cancelled', cancelledReason: reason });
    if (claimed.affected !== 1) throw new ApiException(409, 'activity_changed', 'The activity was changed or started in the meantime. Reload and try again.');
    await this.audit.record({ action: 'system:activity-cancel', outcome: 'success', actorId: actor.id, resourceType: 'system', resourceId: id, details: { ...this.auditDetails(row), reason }, targetLabel: row.title, changes: { status: change('Scheduled', 'Cancelled') } });
    this.upcoming.invalidate();
    const cancelled = await this.find(id);
    if (await this.notices.wasAnnounced(id)) this.announce(cancelled, 'cancelled', noticeKey.cancelled());
    return this.dto(cancelled);
  }

  async approve(actor: Actor, id: string, now = new Date()): Promise<ActivityDto> {
    await this.ready();
    const row = await this.find(id);
    await this.assertAllowed(actor, row.type);
    if (!row.requiresApproval || row.approvedById) throw new ApiException(409, 'not_pending', 'This activity is not waiting for approval');
    if (row.createdById === actor.id) throw new ApiException(403, 'self_approval', 'You cannot approve your own activity. Ask another administrator.');
    if (row.status !== 'scheduled' || row.startsAt.getTime() <= now.getTime()) throw new ApiException(409, 'activity_expired', 'This activity has already started or passed its start time');
    const result = await this.dataSource
      .createQueryBuilder()
      .update(ScheduledActivityEntity)
      .set({ approvedById: actor.id, approvedAt: now })
      .where('id = :id AND status = :status AND approved_by_id IS NULL', { id, status: 'scheduled' })
      .execute();
    if (result.affected !== 1) throw new ApiException(409, 'not_pending', 'This activity is not waiting for approval');
    await this.audit.record({ action: 'system:activity-approve', outcome: 'success', actorId: actor.id, resourceType: 'system', resourceId: id, details: this.auditDetails(row), targetLabel: row.title, changes: { approval: change('Waiting for approval', 'Approved') } });
    this.upcoming.invalidate();
    const approved = await this.find(id);
    this.announce(approved, 'scheduled', noticeKey.scheduled());
    return this.dto(approved);
  }

  async get(id: string): Promise<ActivityDto> {
    await this.ready();
    return this.dto(await this.find(id));
  }

  async list(query: ListActivitiesQuery) {
    await this.ready();
    const where: FindOptionsWhere<ScheduledActivityEntity> = {
      ...(query.status ? { status: query.status } : {}),
      ...(query.type ? { type: query.type } : {}),
    };
    if (query.from && query.to) where.startsAt = Between(new Date(query.from), new Date(new Date(query.to).getTime() - 1));
    else if (query.from) where.startsAt = MoreThanOrEqual(new Date(query.from));
    else if (query.to) where.startsAt = LessThan(new Date(query.to));
    const [rows, total] = await this.dataSource.getRepository(ScheduledActivityEntity).findAndCount({
      where,
      order: { startsAt: query.order === 'asc' ? 'ASC' : 'DESC', id: 'ASC' },
      skip: (query.page - 1) * query.limit,
      take: query.limit,
    });
    return toPage(await this.dtos(rows), total, query);
  }

  /** What users will read, for every notice the activity will send, in every channel. Nothing is saved or sent. */
  async preview(input: CreateActivityInput, now = new Date()) {
    const draft = draftFromInput(input, this.runtime.scheduleTimeZone(), now);
    const row = Object.assign(new ScheduledActivityEntity(), { ...draft, status: 'scheduled' as ActivityStatus });
    const context = contextOf(row);
    const entry = (kind: NoticeKind, when: Date | null, minutes?: number) => ({
      kind: kind as 'scheduled' | 'reminder' | 'start' | 'end' | 'moved' | 'cancelled',
      when: when?.toISOString() ?? null,
      channels: renderChannels(renderNotice(kind, context, minutes === undefined ? {} : { minutes }), draft.channels),
    });
    const reminders = draft.reminders.filter((minutes) => draft.startsAt.getTime() - minutes * 60_000 > now.getTime()).map((minutes) => entry('reminder', new Date(draft.startsAt.getTime() - minutes * 60_000), minutes));
    const hasEnd = draft.endsAt !== null || !['maintenance', 'feature_downtime'].includes(draft.type);
    return {
      banner: renderBanner(context, 'scheduled'),
      notices: [entry('scheduled', now), ...reminders, entry('start', draft.startsAt), ...(hasEnd ? [entry('end', draft.endsAt)] : []), entry('moved', null), entry('cancelled', null)],
    };
  }

  private announce(row: ScheduledActivityEntity, kind: NoticeKind, key: string): void {
    void this.notices.publish(row, kind, key).catch((error: unknown) => this.logger.error(`Could not announce activity ${row.id}`, error instanceof Error ? error.stack : error));
  }

  private requiresApproval(type: string): boolean {
    if (!NEEDS_APPROVAL.has(type) || !this.executor.consoleEnabled) return false;
    return this.config.get('SYSTEM_CONFIG_APPROVALS', { infer: true }) >= 2;
  }

  private async assertAllowed(actor: Actor, type: string): Promise<void> {
    const needed = REQUIRED_PERMISSION[type];
    if (!needed) return;
    if (!this.executor.consoleEnabled) throw new ApiException(409, 'console_disabled', 'The system console is turned off on this server, so this kind of activity cannot be scheduled');
    if (!(await this.access.decide(actor, needed)).allowed) throw new ApiException(403, 'forbidden', `Scheduling this kind of activity also needs the ${needed} permission`);
  }

  private async assertRelations(draft: ActivityDraft): Promise<void> {
    if (draft.audience !== 'all') {
      const known = new Set((await this.dataSource.getRepository(RoleEntity).find({ where: { name: In(draft.audience) }, select: { name: true } })).map((role) => role.name));
      const unknown = draft.audience.filter((name) => !known.has(name));
      if (unknown.length > 0) throw new ApiException(400, 'unknown_roles', `These roles do not exist: ${unknown.join(', ')}`);
    }
    if (draft.type === 'config_change') {
      const found = await this.configVersionExists(draft.payload.service ?? 'api', draft.payload.version ?? 0);
      if (!found) throw new ApiException(400, 'unknown_config_version', 'That configuration version does not exist or was never applied');
    }
  }

  private async configVersionExists(service: 'api' | 'web', version: number): Promise<boolean> {
    if (!this.executor.consoleEnabled) return false;
    return this.moduleRef.get(ConfigAdminService, { strict: false }).isApplied(service, version);
  }

  private assertScheduled(row: ScheduledActivityEntity): void {
    if (row.status !== 'scheduled') throw new ApiException(409, 'activity_locked', row.status === 'in_progress' ? 'This activity has already started and can no longer be changed' : `This activity is ${row.status} and can no longer be changed`);
  }

  private async find(id: string): Promise<ScheduledActivityEntity> {
    const row = await this.dataSource.getRepository(ScheduledActivityEntity).findOneBy({ id });
    if (!row) throw new ApiException(404, 'activity_not_found', 'That activity does not exist');
    return row;
  }

  /** The changed fields in plain values; the payload can hold anything, so it only shows as changed. */
  private fieldChanges(before: object, after: object, fields: readonly string[]) {
    const result = diffFields(before as Record<string, unknown>, after as Record<string, unknown>, fields.filter((f) => f !== 'payload'));
    return fields.includes('payload') ? { ...result, payload: change('Previous details', 'Updated details') } : result;
  }

  private auditDetails(row: Pick<ScheduledActivityEntity, 'type' | 'title' | 'startsAt' | 'endsAt' | 'audience' | 'impact' | 'timezone'>) {
    return { type: row.type, title: row.title, startsAt: row.startsAt.toISOString(), endsAt: row.endsAt?.toISOString() ?? null, audience: row.audience, impact: row.impact, timezone: row.timezone };
  }

  private async dto(row: ScheduledActivityEntity): Promise<ActivityDto> {
    return (await this.dtos([row]))[0]!;
  }

  private async dtos(rows: readonly ScheduledActivityEntity[]): Promise<ActivityDto[]> {
    const ids = [...new Set(rows.flatMap((row) => [row.createdById, row.approvedById]).filter((id): id is string => !!id))];
    const users = ids.length > 0 ? await this.dataSource.getRepository(UserEntity).find({ where: { id: In(ids) }, select: { id: true, firstName: true, lastName: true } }) : [];
    const names = new Map(users.map((user) => [user.id, `${user.firstName} ${user.lastName}`.trim()]));
    const person = (id: string | null) => (id ? { id, name: names.get(id) ?? 'Unknown user' } : null);
    return rows.map((row) => ({
      id: row.id,
      type: row.type,
      title: row.title,
      startsAt: row.startsAt.toISOString(),
      endsAt: row.endsAt?.toISOString() ?? null,
      timezone: row.timezone,
      payload: row.payload,
      audience: row.audience,
      impact: row.impact,
      affected: row.affected,
      message: row.message,
      channels: row.channels,
      reminders: row.reminders,
      status: row.status,
      requiresApproval: row.requiresApproval,
      approvedBy: person(row.approvedById),
      createdBy: person(row.createdById),
      cancelledReason: row.cancelledReason,
      revision: row.revision,
      executedAt: row.executedAt?.toISOString() ?? null,
      startedAt: row.startedAt?.toISOString() ?? null,
      endedAt: row.endedAt?.toISOString() ?? null,
      result: row.result ? { ...(row.result.outcome ? { outcome: row.result.outcome } : {}), ...(row.result.reason ? { reason: row.result.reason } : {}) } : null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    }));
  }
}
