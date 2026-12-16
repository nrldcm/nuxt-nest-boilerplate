import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import type { Subscription } from 'rxjs';
import { ReadReplica } from '../database/read-replica.js';
import { AuditService } from './audit.service.js';

const ADMIN_WRITE = /^(users|roles|policies):(?!read$|simulate$)/;

/** After an admin change, sends list reads to the primary for a moment, so the list that reloads right after a save shows it. */
@Injectable()
export class RecentWritesListener implements OnModuleInit, OnModuleDestroy {
  private subscription?: Subscription;

  constructor(
    private readonly audit: AuditService,
    private readonly replica: ReadReplica,
  ) {}

  onModuleInit(): void {
    this.subscription = this.audit.events$.subscribe((event) => {
      if (event.outcome === 'success' && ADMIN_WRITE.test(event.action)) this.replica.preferPrimary();
    });
  }

  onModuleDestroy(): void {
    this.subscription?.unsubscribe();
  }
}
