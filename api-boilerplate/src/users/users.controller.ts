import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { ApiCreatedResponse, ApiNoContentResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { z } from 'zod';
import { RequireAnyPermission, RequirePermission } from '../access-control/access.policy.js';
import type { AuthUser } from '../auth/auth-user.js';
import { listSessionsQuerySchema, sessionIdSchema, sessionListSchema, type ListSessionsQuery } from '../auth/sessions/sessions.schemas.js';
import { RequireStepUp } from '../auth/step-up.js';
import { ApiCommonErrors, ApiConflict, ApiNotFound } from '../common/http/error-response.js';
import { uuidSchema } from '../common/http/pagination.js';
import {
  assignableRolesSchema,
  assignRolesSchema,
  createUserSchema,
  listUsersQuerySchema,
  resetPasswordSchema,
  updateUserSchema,
  updateUserStatusSchema,
  userPageSchema,
  userSchema,
  type CreateUserInput,
  type ListUsersQuery,
  type UpdateUserInput,
} from './users.schemas.js';
import { UsersService } from './users.service.js';

@ApiTags('Users')
@ApiCommonErrors()
@Controller('users')
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Get()
  @RequirePermission('users:read')
  @ApiOperation({ summary: 'List users', description: 'Only users inside the caller\'s ABAC read scope are returned.' })
  @ApiOkResponse({ standardSchema: userPageSchema })
  list(@CurrentUser() actor: AuthUser, @Query({ schema: listUsersQuerySchema }) query: ListUsersQuery) {
    return this.users.list(actor, query);
  }

  @Get('assignable-roles')
  @RequireAnyPermission('users:create', 'users:assign-roles')
  @ApiOperation({
    summary: 'List the roles the caller can assign',
    description:
      'Roles below the caller\'s level whose grants the caller holds too, highest level first. Needs no roles:read.',
  })
  @ApiOkResponse({ standardSchema: assignableRolesSchema })
  assignableRoles(@CurrentUser() actor: AuthUser) {
    return this.users.assignableRoles(actor);
  }

  @Get(':id')
  @RequirePermission('users:read')
  @ApiOperation({ summary: 'Get a user' })
  @ApiOkResponse({ standardSchema: userSchema })
  @ApiNotFound('User')
  get(@CurrentUser() actor: AuthUser, @Param('id', { schema: uuidSchema }) id: string) {
    return this.users.get(actor, id);
  }

  @Post()
  @RequirePermission('users:create')
  @ApiOperation({
    summary: 'Create a user',
    description: 'Roles must be below the caller\'s own level. Without roleIds the "user" role is assigned.',
  })
  @ApiCreatedResponse({ standardSchema: userSchema })
  @ApiNotFound('Role')
  @ApiConflict('Email already in use, or the password contains the email or name')
  create(@CurrentUser() actor: AuthUser, @Body({ schema: createUserSchema }) body: CreateUserInput) {
    return this.users.create(actor, body);
  }

  @Patch(':id')
  @RequirePermission('users:update')
  @ApiOperation({
    summary: 'Update profile fields',
    description: 'Field-level ABAC: each grant may restrict which fields the caller can change.',
  })
  @ApiOkResponse({ standardSchema: userSchema })
  @ApiNotFound('User')
  @ApiConflict('Email already in use, or concurrent modification')
  update(
    @CurrentUser() actor: AuthUser,
    @Param('id', { schema: uuidSchema }) id: string,
    @Body({ schema: updateUserSchema }) body: UpdateUserInput,
  ) {
    return this.users.update(actor, id, body);
  }

  @Patch(':id/status')
  @RequirePermission('users:manage-status')
  @ApiOperation({ summary: 'Activate, suspend or mark a user pending', description: 'Suspending ends every session.' })
  @ApiOkResponse({ standardSchema: userSchema })
  @ApiNotFound('User')
  @ApiConflict('Concurrent modification')
  updateStatus(
    @CurrentUser() actor: AuthUser,
    @Param('id', { schema: uuidSchema }) id: string,
    @Body({ schema: updateUserStatusSchema }) body: z.infer<typeof updateUserStatusSchema>,
  ) {
    return this.users.updateStatus(actor, id, body.status);
  }

  @Post(':id/unlock')
  @HttpCode(200)
  @RequirePermission('users:manage-status')
  @ApiOperation({ summary: 'Clear a sign-in lockout' })
  @ApiOkResponse({ standardSchema: userSchema })
  @ApiNotFound('User')
  unlock(@CurrentUser() actor: AuthUser, @Param('id', { schema: uuidSchema }) id: string) {
    return this.users.unlock(actor, id);
  }

  @Delete(':id/sessions')
  @HttpCode(204)
  @RequirePermission('users:manage-status')
  @ApiOperation({ summary: 'End every session of a user' })
  @ApiNoContentResponse({ description: 'Sessions ended' })
  @ApiNotFound('User')
  revokeSessions(@CurrentUser() actor: AuthUser, @Param('id', { schema: uuidSchema }) id: string) {
    return this.users.revokeSessions(actor, id);
  }

  @Get(':id/sessions')
  @RequirePermission('users:read')
  @ApiOperation({
    summary: 'Sessions of a user',
    description: 'Open sessions with status, browser, IP and approximate location; `include=ended` adds the ones that ended recently. Only users inside the caller\'s read scope.',
  })
  @ApiOkResponse({ standardSchema: sessionListSchema })
  @ApiNotFound('User')
  listSessions(
    @CurrentUser() actor: AuthUser,
    @Param('id', { schema: uuidSchema }) id: string,
    @Query({ schema: listSessionsQuerySchema }) query: ListSessionsQuery,
  ) {
    return this.users.listSessions(actor, id, query);
  }

  @Delete(':id/sessions/:sid')
  @HttpCode(204)
  @RequirePermission('users:revoke-sessions')
  @RequireStepUp('sensitive')
  @ApiOperation({
    summary: 'End one session of a user',
    description: 'The caller must outrank the user. Needs a step-up token. The user is notified.',
  })
  @ApiNoContentResponse({ description: 'Session ended' })
  @ApiNotFound('User or session')
  revokeSession(
    @CurrentUser() actor: AuthUser,
    @Param('id', { schema: uuidSchema }) id: string,
    @Param('sid', { schema: sessionIdSchema }) sessionId: string,
  ) {
    return this.users.revokeSession(actor, id, sessionId);
  }

  @Put(':id/roles')
  @RequirePermission('users:assign-roles')
  @ApiOperation({ summary: 'Replace the roles of a user', description: 'Roles must be below the caller\'s own level.' })
  @ApiOkResponse({ standardSchema: userSchema })
  @ApiNotFound('User or role')
  assignRoles(
    @CurrentUser() actor: AuthUser,
    @Param('id', { schema: uuidSchema }) id: string,
    @Body({ schema: assignRolesSchema }) body: z.infer<typeof assignRolesSchema>,
  ) {
    return this.users.assignRoles(actor, id, body.roleIds);
  }

  @Post(':id/reset-password')
  @HttpCode(204)
  @RequirePermission('users:reset-password')
  @RequireStepUp('sensitive')
  @ApiOperation({ summary: 'Set a new password for a user', description: 'Ends every session of the user.' })
  @ApiNoContentResponse({ description: 'Password changed' })
  @ApiNotFound('User')
  resetPassword(
    @CurrentUser() actor: AuthUser,
    @Param('id', { schema: uuidSchema }) id: string,
    @Body({ schema: resetPasswordSchema }) body: z.infer<typeof resetPasswordSchema>,
  ) {
    return this.users.resetPassword(actor, id, body.newPassword);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('users:delete')
  @RequireStepUp('sensitive')
  @ApiOperation({ summary: 'Delete a user', description: 'Soft delete: the email is released and sessions end.' })
  @ApiNoContentResponse({ description: 'User deleted' })
  @ApiNotFound('User')
  remove(@CurrentUser() actor: AuthUser, @Param('id', { schema: uuidSchema }) id: string) {
    return this.users.remove(actor, id);
  }
}
