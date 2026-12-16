import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { Subscription } from 'rxjs';
import type { DataSource } from 'typeorm';
import type { AuditEvent } from '../audit/audit-event.js';
import { AuditService } from '../audit/audit.service.js';
import { AuditTrailEntity } from '../audit/entities/audit-trail.entity.js';
import { InAppNotificationsService } from '../notifications/in-app-notifications.service.js';
import { UserEntity } from '../users/entities/user.entity.js';
import { CONSOLE_ACTIONS, consoleNotice } from './system-notices.js';

const COMMIT_WAITS_MS = [200, 400, 800, 1600, 3200];

/** Tells every developer about each configuration change and restart. */
@Injectable()
export class SystemNotifier implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SystemNotifier.name);
  private subscription?: Subscription;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly audit: AuditService,
    private readonly inApp: InAppNotificationsService,
  ) {}

  onModuleInit(): void {
    this.subscription = this.audit.events$.subscribe((event) => {
      if (!CONSOLE_ACTIONS.has(event.action)) return;
      void this.handle(event).catch((error) => this.logger.error(`Could not notify for ${event.action}`, error instanceof Error ? error.stack : error));
    });
  }

  onModuleDestroy(): void {
    this.subscription?.unsubscribe();
  }

  async handle(event: AuditEvent): Promise<void> {
    if (event.transactional && !(await this.committed(event.id))) return;
    const actor = event.actorId ? await this.dataSource.getRepository(UserEntity).findOneBy({ id: event.actorId }) : null;
    const draft = consoleNotice(event, actor ? `${actor.firstName} ${actor.lastName}`.trim() : '');
    if (draft) await this.inApp.broadcast({ ...draft, type: `${draft.type}`.slice(0, 60) });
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
}
