import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { ApiConflictResponse, ApiNotFoundResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { z } from 'zod';
import { Authenticated } from '../access-control/access.policy.js';
import type { AuthUser } from '../auth/auth-user.js';
import { ApiCommonErrors, errorResponseSchema } from '../common/http/error-response.js';
import { uuidSchema } from '../common/http/pagination.js';
import { InboxService } from './inbox.service.js';
import {
  bulkResultSchema,
  bulkSchema,
  listNotificationsQuerySchema,
  mutationResultSchema,
  notificationCountsSchema,
  notificationDetailSchema,
  notificationPageSchema,
  patchNotificationSchema,
  readAllSchema,
  type ListNotificationsQuery,
} from './notifications.schemas.js';

const NotFound = () => ApiNotFoundResponse({ description: 'Notification not found (or not yours)', standardSchema: errorResponseSchema });

@ApiTags('Notifications')
@ApiCommonErrors()
@Controller('notifications')
export class InboxController {
  constructor(private readonly inbox: InboxService) {}

  @Get()
  @Authenticated()
  @ApiOperation({ summary: 'List your notifications', description: 'Keyset pagination, newest first. Summaries only; use GET /notifications/:id for details.' })
  @ApiOkResponse({ standardSchema: notificationPageSchema })
  list(@CurrentUser() user: AuthUser, @Query({ schema: listNotificationsQuerySchema }) query: ListNotificationsQuery) {
    return this.inbox.list(user.id, query);
  }

  @Get('counts')
  @Authenticated()
  @ApiOperation({ summary: 'Notification counts', description: 'Inbox total, unread, unread by severity and category; archived total; all. Derived from row state.' })
  @ApiOkResponse({ standardSchema: notificationCountsSchema })
  counts(@CurrentUser() user: AuthUser) {
    return this.inbox.counts(user.id);
  }

  @Post('read-all')
  @HttpCode(200)
  @Authenticated()
  @ApiOperation({ summary: 'Mark every notification read', description: 'Optionally only one category.' })
  @ApiOkResponse({ standardSchema: mutationResultSchema })
  readAll(@CurrentUser() user: AuthUser, @Body({ schema: readAllSchema }) body: z.infer<typeof readAllSchema>) {
    return this.inbox.readAll(user.id, body.category);
  }

  @Post('archive-read')
  @HttpCode(200)
  @Authenticated()
  @ApiOperation({ summary: 'Archive everything that has been read' })
  @ApiOkResponse({ standardSchema: mutationResultSchema })
  archiveRead(@CurrentUser() user: AuthUser) {
    return this.inbox.archiveRead(user.id);
  }

  @Post('bulk')
  @HttpCode(200)
  @Authenticated()
  @ApiOperation({ summary: 'Act on up to 100 notifications', description: 'The response lists the result for each id: ok, not_found or conflict (an unread critical cannot be deleted).' })
  @ApiOkResponse({ standardSchema: bulkResultSchema })
  bulk(@CurrentUser() user: AuthUser, @Body({ schema: bulkSchema }) body: z.infer<typeof bulkSchema>) {
    return this.inbox.bulk(user.id, body.ids, body.action);
  }

  @Get(':id')
  @Authenticated()
  @ApiOperation({ summary: 'One notification with its details', description: 'Does not mark it read; the client does that explicitly.' })
  @ApiOkResponse({ standardSchema: notificationDetailSchema })
  @NotFound()
  async get(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidSchema }) id: string) {
    const row = await this.inbox.get(user.id, id);
    return { id: row.id, category: row.category, type: row.type, severity: row.severity, title: row.title, body: row.body, read: row.readAt !== null, readAt: row.readAt, archivedAt: row.archivedAt, createdAt: row.createdAt, details: row.details };
  }

  @Patch(':id')
  @Authenticated()
  @ApiOperation({ summary: 'Mark read/unread or archive/restore', description: 'Idempotent. Archiving also marks the notification read.' })
  @ApiOkResponse({ standardSchema: mutationResultSchema })
  @NotFound()
  patch(
    @CurrentUser() user: AuthUser,
    @Param('id', { schema: uuidSchema }) id: string,
    @Body({ schema: patchNotificationSchema }) body: z.infer<typeof patchNotificationSchema>,
  ) {
    return this.inbox.patch(user.id, id, body);
  }

  @Delete(':id')
  @Authenticated()
  @ApiOperation({ summary: 'Delete a notification permanently', description: 'The audit-trail entry it came from is kept. An unread critical notification cannot be deleted.' })
  @ApiOkResponse({ standardSchema: mutationResultSchema })
  @NotFound()
  @ApiConflictResponse({ description: 'Unread critical notification', standardSchema: errorResponseSchema })
  remove(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidSchema }) id: string) {
    return this.inbox.remove(user.id, id);
  }
}
