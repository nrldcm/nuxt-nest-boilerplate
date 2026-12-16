import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put } from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { ApiCreatedResponse, ApiNoContentResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { z } from 'zod';
import { RequirePermission } from '../access-control/access.policy.js';
import type { AuthUser } from '../auth/auth-user.js';
import { ApiCommonErrors, ApiConflict, ApiNotFound } from '../common/http/error-response.js';
import { uuidSchema } from '../common/http/pagination.js';
import {
  createRoleSchema,
  permissionListSchema,
  replaceGrantsSchema,
  roleListSchema,
  roleSchema,
  updateRoleSchema,
  type CreateRoleInput,
  type UpdateRoleInput,
} from './roles.schemas.js';
import { RolesService } from './roles.service.js';

@ApiTags('Roles')
@ApiCommonErrors()
@Controller('roles')
export class RolesController {
  constructor(private readonly roles: RolesService) {}

  @Get()
  @RequirePermission('roles:read')
  @ApiOperation({ summary: 'List roles with their grants' })
  @ApiOkResponse({ standardSchema: roleListSchema })
  list(@CurrentUser() actor: AuthUser) {
    return this.roles.list(actor);
  }

  @Get(':id')
  @RequirePermission('roles:read')
  @ApiOperation({ summary: 'Get a role' })
  @ApiOkResponse({ standardSchema: roleSchema })
  @ApiNotFound('Role')
  get(@CurrentUser() actor: AuthUser, @Param('id', { schema: uuidSchema }) id: string) {
    return this.roles.get(actor, id);
  }

  @Post()
  @RequirePermission('roles:create')
  @ApiOperation({
    summary: 'Create a role',
    description: 'The level must be below yours, and you can only grant permissions you hold unconditionally.',
  })
  @ApiCreatedResponse({ standardSchema: roleSchema })
  @ApiConflict('A role with this name already exists')
  create(@CurrentUser() actor: AuthUser, @Body({ schema: createRoleSchema }) body: CreateRoleInput) {
    return this.roles.create(actor, body);
  }

  @Patch(':id')
  @RequirePermission('roles:update')
  @ApiOperation({ summary: 'Update a role description or level', description: 'Built-in roles cannot be changed.' })
  @ApiOkResponse({ standardSchema: roleSchema })
  @ApiNotFound('Role')
  @ApiConflict('Concurrent modification')
  update(
    @CurrentUser() actor: AuthUser,
    @Param('id', { schema: uuidSchema }) id: string,
    @Body({ schema: updateRoleSchema }) body: UpdateRoleInput,
  ) {
    return this.roles.update(actor, id, body);
  }

  @Put(':id/grants')
  @RequirePermission('roles:update')
  @ApiOperation({
    summary: 'Replace the grants of a role',
    description: 'Each grant is a permission with an optional ABAC condition and field restriction.',
  })
  @ApiOkResponse({ standardSchema: roleSchema })
  @ApiNotFound('Role')
  @ApiConflict('Concurrent modification')
  replaceGrants(
    @CurrentUser() actor: AuthUser,
    @Param('id', { schema: uuidSchema }) id: string,
    @Body({ schema: replaceGrantsSchema }) body: z.infer<typeof replaceGrantsSchema>,
  ) {
    return this.roles.replaceGrants(actor, id, body.grants);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('roles:delete')
  @ApiOperation({ summary: 'Delete a role', description: 'Fails while the role is assigned to users.' })
  @ApiNoContentResponse({ description: 'Role deleted' })
  @ApiNotFound('Role')
  @ApiConflict('The role is still assigned')
  remove(@CurrentUser() actor: AuthUser, @Param('id', { schema: uuidSchema }) id: string) {
    return this.roles.remove(actor, id);
  }
}

@ApiTags('Permissions')
@ApiCommonErrors()
@Controller('permissions')
export class PermissionsController {
  constructor(private readonly roles: RolesService) {}

  @Get()
  @RequirePermission('permissions:read')
  @ApiOperation({ summary: 'List the permission catalog' })
  @ApiOkResponse({ standardSchema: permissionListSchema })
  list() {
    return this.roles.permissions();
  }
}
