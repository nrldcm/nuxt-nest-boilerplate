import { Body, Controller, Get, Headers, HttpCode, Param, Post, Query, UseFilters } from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { ApiNoContentResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { RequirePermission } from '../access-control/access.policy.js';
import type { AuthUser } from '../auth/auth-user.js';
import { StepUpPort } from '../auth/identity-ports.js';
import { RecoveryService } from '../auth/recovery.service.js';
import { RateLimitedFilter } from '../auth/rate-limited.exception.js';
import { ApiCommonErrors, ApiConflict, ApiNotFound } from '../common/http/error-response.js';
import {
  approveUserSchema,
  listRecoveryQuerySchema,
  recoveryPageSchema,
  rejectUserSchema,
  uuidSchema,
  type ApproveUserInput,
  type ListRecoveryQuery,
  type RejectUserInput,
} from './user-approval.schemas.js';
import { UserApprovalService } from './user-approval.service.js';
import { userSchema } from './users.schemas.js';

/** Registered before UsersController so `recovery-requests` is not read as a `:id`. */
@ApiTags('Users')
@ApiCommonErrors()
@UseFilters(RateLimitedFilter)
@Controller('users')
export class UserApprovalController {
  constructor(
    private readonly approval: UserApprovalService,
    private readonly recovery: RecoveryService,
    private readonly stepUp: StepUpPort,
  ) {}

  @Get('recovery-requests')
  @RequirePermission('users:reset-mfa')
  @ApiOperation({ summary: 'Account recovery requests (lost MFA)', description: 'Open requests expire after 7 days.' })
  @ApiOkResponse({ standardSchema: recoveryPageSchema })
  listRecovery(@Query({ schema: listRecoveryQuerySchema }) query: ListRecoveryQuery) {
    return this.recovery.list(query);
  }

  @Post('recovery-requests/:id/approve')
  @HttpCode(204)
  @RequirePermission('users:reset-mfa')
  @ApiOperation({
    summary: 'Approve a recovery request',
    description: 'Removes every MFA method of the user and ends their sessions. Needs a step-up token; the caller must outrank the user.',
  })
  @ApiNoContentResponse({ description: 'MFA reset' })
  @ApiNotFound('Recovery request')
  @ApiConflict('The request was already decided')
  async approveRecovery(
    @CurrentUser() actor: AuthUser,
    @Param('id', { schema: uuidSchema }) id: string,
    @Headers('x-step-up') stepUpToken: string | undefined,
  ) {
    await this.stepUp.assert(actor, stepUpToken, 'sensitive');
    await this.recovery.approve(actor, id);
  }

  @Post('recovery-requests/:id/reject')
  @HttpCode(204)
  @RequirePermission('users:reset-mfa')
  @ApiOperation({ summary: 'Reject a recovery request' })
  @ApiNoContentResponse({ description: 'Rejected' })
  @ApiNotFound('Recovery request')
  @ApiConflict('The request was already decided')
  rejectRecovery(@CurrentUser() actor: AuthUser, @Param('id', { schema: uuidSchema }) id: string) {
    return this.recovery.reject(actor, id);
  }

  @Post(':id/approve')
  @HttpCode(200)
  @RequirePermission('users:approve')
  @ApiOperation({
    summary: 'Approve a pending sign-up',
    description:
      'Needs a verified email. Assigns the given roles (below the caller\'s level, grants the caller holds), activates the account and sends the onboarding email and SMS.',
  })
  @ApiOkResponse({ standardSchema: userSchema })
  @ApiNotFound('User or role')
  @ApiConflict('The user is not pending, or the email is not verified')
  approve(
    @CurrentUser() actor: AuthUser,
    @Param('id', { schema: uuidSchema }) id: string,
    @Body({ schema: approveUserSchema }) body: ApproveUserInput,
  ) {
    return this.approval.approve(actor, id, body);
  }

  @Post(':id/reject')
  @HttpCode(204)
  @RequirePermission('users:approve')
  @ApiOperation({ summary: 'Reject a pending sign-up', description: 'Soft-deletes the user and emails them.' })
  @ApiNoContentResponse({ description: 'Rejected' })
  @ApiNotFound('User')
  @ApiConflict('The user is not pending')
  reject(
    @CurrentUser() actor: AuthUser,
    @Param('id', { schema: uuidSchema }) id: string,
    @Body({ schema: rejectUserSchema }) body: RejectUserInput,
  ) {
    return this.approval.reject(actor, id, body.reason);
  }
}
