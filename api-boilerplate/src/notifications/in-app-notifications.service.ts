import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import type { Subscription } from 'rxjs';
import { In, MoreThan, MoreThanOrEqual, type DataSource } from 'typeorm';
import { AuditService } from '../audit/audit.service.js';
import type { AuditEvent } from '../audit/audit-event.js';
import { AuditTrailEntity } from '../audit/entities/audit-trail.entity.js';
import { AuthUserLoader } from '../auth/auth-user.loader.js';
import { UserSecuritySettingsEntity } from '../auth/entities/user-security.entities.js';
import { parseUserAgent } from '../common/user-agent.js';
import type { Env } from '../config/env.js';
import { newId } from '../database/columns.js';
import { UserEntity } from '../users/entities/user.entity.js';
import { SettingsService } from '../settings/settings.service.js';
import type { BroadcastDraft, BroadcastResult } from './broadcast.js';
import { effectivePreferences, resolveChannels } from './delivery-preferences.js';
import { UserNotificationEntity, type NotificationDetails } from './entities/user-notification.entity.js';
import { InboxService } from './inbox.service.js';
import { FAILED_LOGIN_TYPE, FAILED_LOGIN_WINDOW_MS, mapAuditEvent, type NotificationDraft } from './in-app.mapping.js';
import { NotificationsService, type SendInput } from './notifications.service.js';

const PURGE_INTERVAL_MS = 3600_000;
const COMMIT_WAITS_MS = [200, 400, 800, 1600, 3200];
const MAX_RECENT_ATTEMPTS = 5;
const BROADCAST_PAGE = 200;
const BROADCAST_INSERT_CHUNK = 100;

/**
 * Turns audit events into inbox notifications (and email/SMS copies, per delivery preferences).
 * It only listens to AuditService: no other service calls it.
 */
/** Without a clock time: the server does not know the reader's time zone. The page shows the time of every attempt. */
export function failedAttemptsText(count: number, firstAt: Date, now: Date): string {
  const minutes = Math.max(1, Math.ceil((now.getTime() - firstAt.getTime()) / 60_000));
  return `${count} failed sign-in attempts within ${minutes} minute${minutes === 1 ? '' : 's'}.`;
}

@Injectable()
export class InAppNotificationsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(InAppNotificationsService.name);
  private subscription?: Subscription;
  private timer?: NodeJS.Timeout;
  private readonly retentionDays: number;
  private readonly webBaseUrl: string;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly audit: AuditService,
    private readonly loader: AuthUserLoader,
    private readonly settings: SettingsService,
    private readonly notifications: NotificationsService,
    private readonly inbox: InboxService,
    config: ConfigService<Env, true>,
  ) {
    this.retentionDays = config.get('NOTIFICATIONS_RETENTION_DAYS', { infer: true });
    this.webBaseUrl = config.get('WEB_BASE_URL', { infer: true }).replace(/\/$/, '');
  }

  onModuleInit(): void {
    this.subscription = this.audit.events$.subscribe((event) => {
      void this.handle(event).catch((error) => this.logger.error(`Could not notify for ${event.action}`, error instanceof Error ? error.stack : error));
    });
    this.timer = setInterval(() => void this.purge().catch((error) => this.logger.error('Notification purge failed', error instanceof Error ? error.stack : error)), PURGE_INTERVAL_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    this.subscription?.unsubscribe();
    if (this.timer) clearInterval(this.timer);
  }

  async purge(now = new Date()): Promise<number> {
    if (this.retentionDays <= 0) return 0;
    return this.inbox.purgeOlderThan(new Date(now.getTime() - this.retentionDays * 24 * 3600_000));
  }

  /** Notifies a whole audience (everyone, or the holders of some roles). Resuming a broadcast skips the users already notified. */
  async broadcast(draft: BroadcastDraft): Promise<BroadcastResult> {
    const result: BroadcastResult = { inApp: 0, email: 0, sms: 0 };
    const org = await this.settings.notifications();
    const sendEmail = !!draft.extraChannels?.includes('email') && org.email;
    const sendSms = !!draft.extraChannels?.includes('sms') && org.sms;
    const repository = this.dataSource.getRepository(UserNotificationEntity);
    const occurredAt = draft.occurredAt ?? new Date();
    const details = {
      occurredAt: occurredAt.toISOString(),
      actions: [...(draft.actions ?? [])],
      ...(draft.changes ? { changes: draft.changes } : {}),
    } as NotificationDetails;

    let after = '';
    for (;;) {
      const users = await this.dataSource.getRepository(UserEntity).find({
        where: { status: 'active', id: MoreThan(after), ...(draft.audience === 'all' ? {} : { roles: { name: In([...draft.audience]) } }) },
        order: { id: 'ASC' },
        take: BROADCAST_PAGE,
      });
      if (users.length === 0) break;
      after = users[users.length - 1]!.id;
      const ids = users.map((user) => user.id);
      const saved = new Map((await this.dataSource.getRepository(UserSecuritySettingsEntity).find({ where: { userId: In(ids) } })).map((row) => [row.userId, row]));
      const already = draft.resume
        ? new Set((await repository.find({ where: { type: draft.type, userId: In(ids) }, select: { userId: true } })).map((row) => row.userId))
        : new Set<string>();

      const rows = [];
      const messages: SendInput[] = [];
      for (const user of users) {
        if (already.has(user.id)) continue;
        const channels = resolveChannels(draft.category, draft.severity, effectivePreferences(saved.get(user.id)?.notificationPreferences, org), org);
        if (channels.inApp) {
          rows.push({
            id: newId(),
            userId: user.id,
            category: draft.category,
            type: draft.type,
            severity: draft.severity,
            title: draft.title.slice(0, 200),
            body: draft.body.slice(0, 1000),
            details: details as never,
            readAt: null,
            archivedAt: null,
            createdAt: occurredAt,
          });
        }
        const copy = { firstName: user.firstName, title: draft.title, body: draft.body };
        if (sendEmail) messages.push({ channel: 'email', to: user.email, template: 'notification', data: copy, userId: user.id });
        if (sendSms && user.phone && user.phoneVerifiedAt) messages.push({ channel: 'sms', to: user.phone, template: 'notification', data: copy, userId: user.id });
      }
      if (messages.length > 0) {
        // One call for the whole page: with the Redis queue the jobs are added in bulk.
        await this.notifications.sendMany(messages).then(
          (results) => {
            for (const [index, message] of messages.entries()) if (results[index]?.error !== 'not_stored') result[message.channel === 'email' ? 'email' : 'sms'] += 1;
          },
          (error: unknown) => this.logger.error(`Could not queue the messages of broadcast ${draft.type}`, error instanceof Error ? error.stack : error),
        );
      }
      for (let index = 0; index < rows.length; index += BROADCAST_INSERT_CHUNK) {
        const chunk = rows.slice(index, index + BROADCAST_INSERT_CHUNK);
        await repository.insert(chunk);
        result.inApp += chunk.length;
      }
      if (users.length < BROADCAST_PAGE) break;
    }
    return result;
  }

  async handle(event: AuditEvent): Promise<void> {
    const draft = mapAuditEvent(event);
    if (!draft) return;
    if (event.transactional && !(await this.committed(event.id))) return;
    const user = await this.dataSource.getRepository(UserEntity).findOneBy({ id: draft.userId });
    if (!user) return;

    const org = await this.settings.notifications();
    const saved = await this.dataSource.getRepository(UserSecuritySettingsEntity).findOneBy({ userId: user.id });
    const channels = resolveChannels(draft.category, draft.severity, effectivePreferences(saved?.notificationPreferences, org), org);
    const details = await this.buildDetails(event, draft);

    let created = true;
    if (channels.inApp) created = await this.store(draft, details, event);
    if (!created) return;

    const copy = { firstName: user.firstName, title: draft.title, body: draft.body, ...(draft.category === 'security' ? { notMeLink: `${this.webBaseUrl}/forgot-password` } : {}) };
    if (channels.email && !draft.dedicatedEmail) {
      await this.notifications.send({ channel: 'email', to: user.email, template: 'notification', data: copy, userId: user.id });
    }
    if (channels.sms && !draft.dedicatedEmail && user.phone && user.phoneVerifiedAt) {
      await this.notifications.send({ channel: 'sms', to: user.phone, template: 'notification', data: copy, userId: user.id });
    }
  }

  private async committed(auditId: string): Promise<boolean> {
    const repository = this.dataSource.getRepository(AuditTrailEntity);
    if (await repository.existsBy({ id: auditId })) return true;
    for (const wait of COMMIT_WAITS_MS) {
      await new Promise((resolve) => setTimeout(resolve, wait));
      if (await repository.existsBy({ id: auditId })) return true;
    }
    return false;
  }

  private async buildDetails(event: AuditEvent, draft: NotificationDraft): Promise<NotificationDetails> {
    const details: NotificationDetails = {
      occurredAt: event.createdAt.toISOString(),
      ...(event.requestId ? { requestId: event.requestId } : {}),
      auditId: event.id,
      actions: draft.actions,
    };
    if (draft.showNetwork) {
      if (event.ip) details.ip = event.ip;
      if (event.userAgent) details.device = parseUserAgent(event.userAgent);
    }
    if (draft.byAdmin && event.actorId) {
      const actor = await this.loader.load(event.actorId).catch(() => null);
      if (actor) {
        const top = [...actor.user.roles].sort((a, b) => b.level - a.level)[0];
        details.actor = { name: `${actor.user.firstName} ${actor.user.lastName}`.trim(), role: top?.name ?? 'user' };
      }
    }
    if (draft.changes) details.changes = draft.changes;
    return details;
  }

  /** Returns true when a new row was created, false when an existing failed-login group was updated. */
  private async store(draft: NotificationDraft, details: NotificationDetails, event: AuditEvent): Promise<boolean> {
    const repository = this.dataSource.getRepository(UserNotificationEntity);
    const now = event.createdAt;
    if (draft.group === 'login-failed') {
      const attempt = { at: now.toISOString(), ...(details.ip ? { ip: details.ip } : {}), ...(details.device ? { device: details.device.label } : {}) };
      const existing = await repository.findOne({
        where: { userId: draft.userId, type: FAILED_LOGIN_TYPE, createdAt: MoreThanOrEqual(new Date(now.getTime() - FAILED_LOGIN_WINDOW_MS)) },
        order: { createdAt: 'DESC' },
      });
      if (existing?.details?.attempts) {
        const previous = existing.details.attempts;
        const count = previous.count + 1;
        const merged: NotificationDetails = {
          ...existing.details,
          requestId: details.requestId ?? existing.details.requestId,
          auditId: details.auditId,
          ip: details.ip ?? existing.details.ip,
          ...(details.device ? { device: details.device } : {}),
          attempts: { count, firstAt: previous.firstAt, lastAt: attempt.at, recent: [attempt, ...previous.recent].slice(0, MAX_RECENT_ATTEMPTS) },
        } as NotificationDetails;
        await repository.update({ id: existing.id, userId: draft.userId }, {
          body: failedAttemptsText(count, new Date(previous.firstAt), now),
          details: merged as never,
          readAt: null,
          archivedAt: null,
        });
        return false;
      }
      details.attempts = { count: 1, firstAt: attempt.at, lastAt: attempt.at, recent: [attempt] };
    }
    await repository.insert({
      id: newId(),
      userId: draft.userId,
      category: draft.category,
      type: draft.type,
      severity: draft.severity,
      title: draft.title.slice(0, 200),
      body: draft.body.slice(0, 1000),
      details: details as never,
      readAt: null,
      archivedAt: null,
      createdAt: now,
    });
    return true;
  }
}
