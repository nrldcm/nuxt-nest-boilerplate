import { Body, Controller, Get, HttpCode, Param, Post, Put, Query, UseGuards } from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { ApiAcceptedResponse, ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { RequireAnyPermission, RequirePermission } from '../access-control/access.policy.js';
import type { AuthUser } from '../auth/auth-user.js';
import { RequireStepUp } from '../auth/step-up.js';
import { ApiCommonErrors, ApiConflict, ApiNotFound } from '../common/http/error-response.js';
import { uuidSchema } from '../common/http/pagination.js';
import { ConfigAdminService } from './config-admin.service.js';
import { SystemConsoleGuard } from './console.guard.js';
import { InstancesService } from './instances.service.js';
import {
  changeConfigSchema,
  configDiffSchema,
  configQuerySchema,
  configSchema,
  configVersionSchema,
  consoleStatusSchema,
  diffQuerySchema,
  instanceListSchema,
  instancesQuerySchema,
  reasonSchema,
  restartResultSchema,
  restartSchema,
  versionPageSchema,
  versionsQuerySchema,
  type ChangeConfigInput,
  type ReasonInput,
  type RestartInput,
} from './system.schemas.js';
import type { z } from 'zod';

const NotFoundVersion = () => ApiNotFound('Configuration version');

@ApiTags('System console')
@ApiCommonErrors()
@UseGuards(SystemConsoleGuard)
@Controller('system')
export class SystemConsoleController {
  constructor(
    private readonly config: ConfigAdminService,
    private readonly instances: InstancesService,
    private readonly guard: SystemConsoleGuard,
  ) {}

  @Get('status')
  @RequireAnyPermission('system:config:read', 'system:restart')
  @ApiOperation({ summary: 'System console state', description: 'Approval policy, safe mode, latest config versions, versions waiting for approval and whether restarts are available.' })
  @ApiOkResponse({ standardSchema: consoleStatusSchema })
  status() {
    return this.config.status(this.instances.restartAvailability, this.guard.restricted);
  }

  @Get('config')
  @RequirePermission('system:config:read')
  @ApiOperation({
    summary: 'List configuration keys',
    description: 'Every registered key with its source (env, override or default), reload type and whether a restart is pending. A secret value is never returned: only a fingerprint and the last 4 characters.',
  })
  @ApiOkResponse({ standardSchema: configSchema })
  list(@Query({ schema: configQuerySchema }) query: z.infer<typeof configQuerySchema>) {
    return this.config.list(query.service);
  }

  @Put('config')
  @RequirePermission('system:config:write')
  @RequireStepUp('sensitive')
  @ApiOperation({
    summary: 'Change configuration',
    description:
      'Validates the whole configuration with the same schema as the environment and refuses an invalid change before it is saved. Creates a version that is applied at once, or waits as `pending` when four-eyes approval is on. A null value removes the override.',
  })
  @ApiOkResponse({ standardSchema: configVersionSchema })
  @ApiConflict('Another change was saved at the same time')
  change(@CurrentUser() actor: AuthUser, @Body({ schema: changeConfigSchema }) body: ChangeConfigInput) {
    return this.config.change(actor, body);
  }

  @Get('config/versions')
  @RequirePermission('system:config:read')
  @ApiOperation({ summary: 'Configuration history', description: 'Newest first. Each version shows who made it, why, its diff and its status. Secrets appear as fingerprints.' })
  @ApiOkResponse({ standardSchema: versionPageSchema })
  versions(@Query({ schema: versionsQuerySchema }) query: z.infer<typeof versionsQuerySchema>) {
    return this.config.versions(query);
  }

  @Get('config/versions/:id')
  @RequirePermission('system:config:read')
  @ApiOperation({ summary: 'One configuration version' })
  @ApiOkResponse({ standardSchema: configVersionSchema })
  @NotFoundVersion()
  get(@Param('id', { schema: uuidSchema }) id: string) {
    return this.config.get(id);
  }

  @Get('config/versions/:id/diff')
  @RequirePermission('system:config:read')
  @ApiOperation({ summary: 'Diff of a version', description: '`against=previous` is what the version changed. `against=current` is what restoring it would change now.' })
  @ApiOkResponse({ standardSchema: configDiffSchema })
  @NotFoundVersion()
  diff(@Param('id', { schema: uuidSchema }) id: string, @Query({ schema: diffQuerySchema }) query: z.infer<typeof diffQuerySchema>) {
    return this.config.diffFor(id, query.against);
  }

  @Post('config/versions/:id/restore')
  @RequirePermission('system:config:write')
  @RequireStepUp('sensitive')
  @ApiOperation({ summary: 'Restore a version', description: 'Creates a new version that reapplies the values of an applied one; history is never rewritten. It gets the same validation and approval as any change.' })
  @ApiCreatedResponse({ standardSchema: configVersionSchema })
  @NotFoundVersion()
  @ApiConflict('The version cannot be restored or a change was saved at the same time')
  restore(@CurrentUser() actor: AuthUser, @Param('id', { schema: uuidSchema }) id: string, @Body({ schema: reasonSchema }) body: ReasonInput) {
    return this.config.restore(actor, id, body.reason);
  }

  @Post('config/versions/:id/approve')
  @HttpCode(200)
  @RequirePermission('system:config:write')
  @RequireStepUp('sensitive')
  @ApiOperation({ summary: 'Approve a pending version', description: 'A second developer applies a version that waits for four-eyes approval. The author cannot approve their own change.' })
  @ApiOkResponse({ standardSchema: configVersionSchema })
  @NotFoundVersion()
  @ApiConflict('The version is not pending, or the configuration changed since it was proposed')
  approve(@CurrentUser() actor: AuthUser, @Param('id', { schema: uuidSchema }) id: string) {
    return this.config.approve(actor, id);
  }

  @Post('config/versions/:id/reject')
  @HttpCode(200)
  @RequirePermission('system:config:write')
  @RequireStepUp('sensitive')
  @ApiOperation({ summary: 'Reject a pending version' })
  @ApiOkResponse({ standardSchema: configVersionSchema })
  @NotFoundVersion()
  @ApiConflict('The version is not pending')
  reject(@CurrentUser() actor: AuthUser, @Param('id', { schema: uuidSchema }) id: string, @Body({ schema: reasonSchema }) body: ReasonInput) {
    return this.config.reject(actor, id, body.reason);
  }

  @Get('instances')
  @RequireAnyPermission('system:config:read', 'system:restart')
  @ApiOperation({ summary: 'Running instances', description: 'Status, uptime, config version, app version and memory of each instance that reported in during the last 24 hours, and whether restarts are available.' })
  @ApiOkResponse({ standardSchema: instanceListSchema })
  listInstances(@Query({ schema: instancesQuerySchema }) query: z.infer<typeof instancesQuerySchema>) {
    return this.instances.list(query.service);
  }

  @Post('restart')
  @HttpCode(202)
  @RequirePermission('system:restart')
  @RequireStepUp('sensitive')
  @ApiOperation({
    summary: 'Restart servers',
    description:
      'Marks one instance (`single`), every instance one after another (`rolling`) or all at once (`all`). Each instance drains in-flight requests, closes its database pools and exits; the process manager starts it again. Refused with `restart_unsupervised` when RESTART_SUPERVISED is not true.',
  })
  @ApiAcceptedResponse({ standardSchema: restartResultSchema })
  @ApiConflict('Restart is unavailable, already under way, or no instance is running')
  restart(@CurrentUser() actor: AuthUser, @Body({ schema: restartSchema }) body: RestartInput) {
    return this.instances.requestRestart(actor, body);
  }
}
