import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { AuthenticationEvents, type AuthenticationEvent } from '@nestjs/authentication';
import { AuthorizationEvents, type AuthorizationEvent } from '@nestjs/authorization';
import type { Subscription } from 'rxjs';
import { AuditService } from './audit.service.js';

/** Persists authentication and route-level authorization events to the audit log. */
@Injectable()
export class SecurityEventsListener implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('Security');
  private readonly subscriptions: Subscription[] = [];

  constructor(
    private readonly audit: AuditService,
    private readonly authentication: AuthenticationEvents,
    private readonly authorization: AuthorizationEvents,
  ) {}

  onModuleInit(): void {
    this.subscriptions.push(
      this.authentication.events$.subscribe((event) => void this.onAuthentication(event)),
      this.authorization.events$.subscribe((event) => void this.onAuthorization(event)),
    );
  }

  onModuleDestroy(): void {
    this.subscriptions.forEach((s) => s.unsubscribe());
  }

  private async onAuthentication(event: AuthenticationEvent): Promise<void> {
    if (event.type === 'refresh-token-reused') {
      this.logger.warn(`Refresh token reuse detected for user ${event.userId}; token family revoked`);
      await this.audit.record({
        action: 'auth:refresh-token-reused',
        outcome: 'denied',
        actorId: event.userId,
        resourceType: 'users',
        resourceId: event.userId,
        details: { familyId: event.tokenFamilyId },
      });
    } else if (event.type === 'mfa-failed') {
      await this.audit.record({
        action: 'auth:mfa-failed',
        outcome: 'denied',
        actorId: event.userId,
        resourceType: 'users',
        resourceId: event.userId,
        details: { method: event.method, failures: event.failures, locked: event.locked },
      });
    } else if (event.type === 'sign-out') {
      await this.audit.record({
        action: event.everywhere ? 'auth:sign-out-everywhere' : 'auth:sign-out',
        outcome: 'success',
        actorId: event.userId,
        resourceType: 'users',
        resourceId: event.userId,
      });
    }
  }

  private async onAuthorization(event: AuthorizationEvent): Promise<void> {
    const user = event.user as { id?: string } | null;
    await this.audit.record({
      action: typeof event.args[0] === 'string' ? event.args[0] : (event.ability ?? 'route'),
      outcome: 'denied',
      actorId: user?.id ?? null,
      details: { handler: event.handler, reason: event.reason, policy: event.policy },
    });
  }
}
