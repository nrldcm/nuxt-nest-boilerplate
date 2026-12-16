import { Body, Controller, Get, Put } from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { RequirePermission } from '../access-control/access.policy.js';
import type { AuthUser } from '../auth/auth-user.js';
import { RequireStepUp } from '../auth/step-up.js';
import { ApiCommonErrors } from '../common/http/error-response.js';
import { featureKeys } from './features.js';
import { SettingsService } from './settings.service.js';
import { settingsResponseSchema, updateRetentionSchema, updateSettingsSchema, type UpdateRetentionInput, type UpdateSettingsInput } from './settings.schemas.js';

const settingsWithCatalogSchema = settingsResponseSchema
  .extend({ featureKeys: z.array(z.string()).describe('Every feature switch the API knows') })
  .meta({ id: 'SettingsWithCatalog' });

@ApiTags('Settings')
@ApiCommonErrors()
@Controller('settings')
export class SettingsController {
  constructor(private readonly settings: SettingsService) {}

  @Get()
  @RequirePermission('settings:read')
  @ApiOperation({ summary: 'Organization settings', description: 'MFA policy, sign-up, notifications, feature switches and maintenance.' })
  @ApiOkResponse({ standardSchema: settingsWithCatalogSchema })
  async get() {
    return { ...(await this.settings.all()), featureKeys: featureKeys() };
  }

  @Put()
  @RequirePermission('settings:update')
  @ApiOperation({
    summary: 'Change organization settings',
    description:
      'Send only the sections to change; each is merged into the current value (feature switches by key). ' +
      'Validated, audited (every switch change is its own entry) and effective within the cache TTL (10 s at most).',
  })
  @ApiOkResponse({ standardSchema: settingsWithCatalogSchema })
  async update(@CurrentUser() actor: AuthUser, @Body({ schema: updateSettingsSchema }) body: UpdateSettingsInput) {
    return { ...(await this.settings.update(actor, body)), featureKeys: featureKeys() };
  }

  @Put('retention')
  @RequirePermission('settings:update')
  @RequireStepUp('sensitive')
  @ApiOperation({
    summary: 'Change how long audit data is kept',
    description:
      'Days the audit trail, and audit logs and request logs, are kept: 0 keeps them forever, otherwise 90 to 3650. ' +
      'Needs a recent verification. Entries newer than 90 days are never deleted. The change is audited.',
  })
  @ApiOkResponse({ standardSchema: settingsWithCatalogSchema })
  async updateRetention(@CurrentUser() actor: AuthUser, @Body({ schema: updateRetentionSchema }) body: UpdateRetentionInput) {
    return { ...(await this.settings.update(actor, { retention: body })), featureKeys: featureKeys() };
  }
}
