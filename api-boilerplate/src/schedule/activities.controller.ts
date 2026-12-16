import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { z } from 'zod';
import { RequirePermission } from '../access-control/access.policy.js';
import type { AuthUser } from '../auth/auth-user.js';
import { RequireStepUp } from '../auth/step-up.js';
import { ApiCommonErrors, ApiConflict, ApiNotFound } from '../common/http/error-response.js';
import { uuidSchema } from '../common/http/pagination.js';
import { ActivitiesService } from './activities.service.js';
import {
  activityPageSchema,
  activityPreviewSchema,
  activitySchema,
  cancelActivitySchema,
  createActivitySchema,
  listActivitiesQuerySchema,
  updateActivitySchema,
  type CreateActivityInput,
  type ListActivitiesQuery,
  type UpdateActivityInput,
} from './schedule.schemas.js';

@ApiTags('Scheduled activities')
@ApiCommonErrors()
@Controller('system/activities')
export class ActivitiesController {
  constructor(private readonly activities: ActivitiesService) {}

  @Get()
  @RequirePermission('system:schedule')
  @ApiOperation({ summary: 'List scheduled activities', description: 'Filter by status, type and start time. Times are ISO strings in UTC.' })
  @ApiOkResponse({ standardSchema: activityPageSchema })
  list(@Query({ schema: listActivitiesQuerySchema }) query: ListActivitiesQuery) {
    return this.activities.list(query);
  }

  @Post('preview')
  @HttpCode(200)
  @RequirePermission('system:schedule')
  @ApiOperation({ summary: 'Preview what users will read', description: 'Renders the banner and every notice, in every selected channel, exactly as they would be sent. Nothing is saved or sent.' })
  @ApiOkResponse({ standardSchema: activityPreviewSchema })
  preview(@Body({ schema: createActivitySchema }) body: CreateActivityInput) {
    return this.activities.preview(body);
  }

  @Post()
  @RequirePermission('system:schedule')
  @RequireStepUp('sensitive')
  @ApiOperation({
    summary: 'Schedule an activity',
    description: 'Refuses start times in the past. Everyone in the audience is told at once, then reminded before the start. Restarts and configuration changes also need the matching system permission and the system console.',
  })
  @ApiCreatedResponse({ standardSchema: activitySchema })
  @ApiConflict('The system console is off')
  create(@CurrentUser() actor: AuthUser, @Body({ schema: createActivitySchema }) body: CreateActivityInput) {
    return this.activities.create(actor, body);
  }

  @Get(':id')
  @RequirePermission('system:schedule')
  @ApiOperation({ summary: 'One scheduled activity' })
  @ApiOkResponse({ standardSchema: activitySchema })
  @ApiNotFound('Activity')
  get(@Param('id', { schema: uuidSchema }) id: string) {
    return this.activities.get(id);
  }

  @Patch(':id')
  @RequirePermission('system:schedule')
  @RequireStepUp('sensitive')
  @ApiOperation({ summary: 'Reschedule or edit an activity', description: 'Only before it starts. Moving the start or end tells everyone the new time.' })
  @ApiOkResponse({ standardSchema: activitySchema })
  @ApiNotFound('Activity')
  @ApiConflict('The activity already started or was changed')
  update(@CurrentUser() actor: AuthUser, @Param('id', { schema: uuidSchema }) id: string, @Body({ schema: updateActivitySchema }) body: UpdateActivityInput) {
    return this.activities.update(actor, id, body);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission('system:schedule')
  @RequireStepUp('sensitive')
  @ApiOperation({ summary: 'Cancel an activity', description: 'Only before it starts. Everyone who was told is told that nothing changes.' })
  @ApiOkResponse({ standardSchema: activitySchema })
  @ApiNotFound('Activity')
  @ApiConflict('The activity already started or was changed')
  cancel(@CurrentUser() actor: AuthUser, @Param('id', { schema: uuidSchema }) id: string, @Body({ schema: cancelActivitySchema }) body: z.infer<typeof cancelActivitySchema>) {
    return this.activities.cancel(actor, id, body.reason);
  }

  @Post(':id/approve')
  @HttpCode(200)
  @RequirePermission('system:schedule')
  @RequireStepUp('sensitive')
  @ApiOperation({ summary: 'Approve an activity', description: 'With four-eyes approval on, a restart or configuration change waits for a second person. Users are told once it is approved.' })
  @ApiOkResponse({ standardSchema: activitySchema })
  @ApiNotFound('Activity')
  @ApiConflict('The activity is not waiting for approval or has passed its start time')
  approve(@CurrentUser() actor: AuthUser, @Param('id', { schema: uuidSchema }) id: string) {
    return this.activities.approve(actor, id);
  }
}
