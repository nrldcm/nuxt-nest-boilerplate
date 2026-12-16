import { Controller, ForbiddenException, Get, Module, Query } from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Authenticated } from '../access-control/access.policy.js';
import type { AuthUser } from '../auth/auth-user.js';
import { ApiCommonErrors } from '../common/http/error-response.js';
import { NotificationsService } from './notifications.service.js';

const querySchema = z.strictObject({
  channel: z.enum(['email', 'sms']).optional(),
  recipient: z.string().trim().min(1).max(320).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

const outboxItemSchema = z.object({
  id: z.string(),
  channel: z.enum(['email', 'sms']),
  template: z.string(),
  recipient: z.string(),
  subject: z.string().nullable(),
  body: z.string().nullable(),
  payload: z.record(z.string(), z.unknown()).nullable(),
  status: z.enum(['pending', 'sent', 'failed']),
  provider: z.string().nullable(),
  attempts: z.number().int(),
  lastError: z.string().nullable(),
  createdAt: z.iso.datetime(),
  sentAt: z.iso.datetime().nullable(),
});

/** Non-production only (see DevOutboxModule): shows the stored messages, OTP codes included when NOTIFICATIONS_STORE_CONTENT=true. */
@ApiTags('Dev')
@ApiCommonErrors()
@Controller('dev/outbox')
export class DevOutboxController {
  constructor(private readonly notifications: NotificationsService) {}

  @Get()
  @Authenticated()
  @ApiOperation({ summary: 'Dev: notification outbox', description: 'Exists only when NODE_ENV is not production. super_admin only.' })
  @ApiOkResponse({ standardSchema: z.array(outboxItemSchema) })
  async list(@CurrentUser() user: AuthUser, @Query({ schema: querySchema }) query: z.infer<typeof querySchema>) {
    if (!user.isSuperAdmin) throw new ForbiddenException('Only a super admin can read the dev outbox');
    return (await this.notifications.list(query)).map((row) => ({
      id: row.id,
      channel: row.channel,
      template: row.template,
      recipient: row.recipient,
      subject: row.subject,
      body: row.body,
      payload: row.payload,
      status: row.status,
      provider: row.provider,
      attempts: row.attempts,
      lastError: row.lastError,
      createdAt: row.createdAt,
      sentAt: row.sentAt,
    }));
  }
}

@Module({ controllers: [DevOutboxController] })
export class DevOutboxModule {}
