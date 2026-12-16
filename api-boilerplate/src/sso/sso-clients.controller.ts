import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { ApiCreatedResponse, ApiNoContentResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { RequirePermission } from '../access-control/access.policy.js';
import type { AuthUser } from '../auth/auth-user.js';
import { RequireStepUp } from '../auth/step-up.js';
import { ApiCommonErrors, ApiConflict, ApiNotFound } from '../common/http/error-response.js';
import { uuidSchema } from '../common/http/pagination.js';
import { SsoClientsService } from './sso-clients.service.js';
import {
  createSsoClientSchema,
  ssoClientListSchema,
  ssoClientSchema,
  ssoClientWithSecretSchema,
  updateSsoClientSchema,
  type CreateSsoClientInput,
  type UpdateSsoClientInput,
} from './sso.schemas.js';

@ApiTags('Single sign-on')
@ApiCommonErrors()
@Controller('sso/clients')
export class SsoClientsController {
  constructor(private readonly clients: SsoClientsService) {}

  @Get()
  @RequirePermission('sso-clients:read')
  @ApiOperation({ summary: 'List the apps that sign in through single sign-on' })
  @ApiOkResponse({ standardSchema: ssoClientListSchema })
  list(@CurrentUser() actor: AuthUser) {
    return this.clients.list(actor);
  }

  @Get(':id')
  @RequirePermission('sso-clients:read')
  @ApiOperation({ summary: 'Get a single sign-on app' })
  @ApiOkResponse({ standardSchema: ssoClientSchema })
  @ApiNotFound('App')
  get(@CurrentUser() actor: AuthUser, @Param('id', { schema: uuidSchema }) id: string) {
    return this.clients.get(actor, id);
  }

  @Post()
  @RequirePermission('sso-clients:manage')
  @RequireStepUp('sensitive')
  @ApiOperation({
    summary: 'Register a single sign-on app',
    description: 'A confidential app gets a client secret, returned only in this response. Needs a step-up token (X-Step-Up).',
  })
  @ApiCreatedResponse({ standardSchema: ssoClientWithSecretSchema })
  create(@CurrentUser() actor: AuthUser, @Body({ schema: createSsoClientSchema }) body: CreateSsoClientInput) {
    return this.clients.create(actor, body);
  }

  @Patch(':id')
  @RequirePermission('sso-clients:manage')
  @ApiOperation({ summary: 'Change a single sign-on app', description: 'Its type cannot change.' })
  @ApiOkResponse({ standardSchema: ssoClientSchema })
  @ApiNotFound('App')
  @ApiConflict('Concurrent modification')
  update(
    @CurrentUser() actor: AuthUser,
    @Param('id', { schema: uuidSchema }) id: string,
    @Body({ schema: updateSsoClientSchema }) body: UpdateSsoClientInput,
  ) {
    return this.clients.update(actor, id, body);
  }

  @Post(':id/rotate-secret')
  @HttpCode(200)
  @RequirePermission('sso-clients:manage')
  @RequireStepUp('sensitive')
  @ApiOperation({
    summary: 'Replace the client secret of a confidential app',
    description: 'The old secret stops working at once. The new one is returned only in this response. Needs a step-up token.',
  })
  @ApiOkResponse({ standardSchema: ssoClientWithSecretSchema })
  @ApiNotFound('App')
  rotateSecret(@CurrentUser() actor: AuthUser, @Param('id', { schema: uuidSchema }) id: string) {
    return this.clients.rotateSecret(actor, id);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('sso-clients:manage')
  @RequireStepUp('sensitive')
  @ApiOperation({ summary: 'Remove a single sign-on app', description: 'Its codes stop working; tokens it already holds expire normally.' })
  @ApiNoContentResponse({ description: 'App removed' })
  @ApiNotFound('App')
  remove(@CurrentUser() actor: AuthUser, @Param('id', { schema: uuidSchema }) id: string) {
    return this.clients.remove(actor, id);
  }
}
