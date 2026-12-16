import { Body, Controller, Get, Headers, HttpCode, Param, Post, UseFilters } from '@nestjs/common';
import { CurrentUser, Public } from '@nestjs/authentication';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { z } from 'zod';
import { Authenticated } from '../access-control/access.policy.js';
import { ApiCommonErrors, ApiNotFound } from '../common/http/error-response.js';
import { uuidSchema } from '../common/http/pagination.js';
import { env } from '../config/env.js';
import { ApprovalsService, APPROVAL_POLL_AFTER_SECONDS } from './approvals.service.js';
import {
  approvalDecisionResultSchema,
  approvalDecisionSchema,
  approveStartResultSchema,
  approveStartSchema,
  approveStatusResultSchema,
  approveStatusSchema,
  pendingApprovalsSchema,
  stepUpApproveSchema,
  stepUpApproveStartSchema,
  stepUpApproveStatusResultSchema,
} from './approvals.schemas.js';
import type { AuthUser } from './auth-user.js';
import { deviceInfo } from './device-info.js';
import { DevicesService } from './devices.service.js';
import { LoginPipeline } from './login-pipeline.service.js';
import { MfaChallengeService } from './mfa-challenge.service.js';
import { RateLimitedFilter } from './rate-limited.exception.js';
import { StepUpService } from './step-up.js';

const StrictThrottle = () => Throttle({ default: { limit: () => env().AUTH_THROTTLE_LIMIT, ttl: () => env().THROTTLE_TTL_MS } });
/** A waiting screen asks every 2 s (30 a minute), and several people may share one address. */
const PollThrottle = () => Throttle({ default: { limit: () => Math.max(env().AUTH_THROTTLE_LIMIT, 120), ttl: () => env().THROTTLE_TTL_MS } });

@ApiTags('Auth')
@ApiCommonErrors()
@UseFilters(RateLimitedFilter)
@Controller('auth')
export class ApprovalsController {
  constructor(
    private readonly approvals: ApprovalsService,
    private readonly challenges: MfaChallengeService,
    private readonly pipeline: LoginPipeline,
    private readonly stepUp: StepUpService,
    private readonly devices: DevicesService,
  ) {}

  @Post('mfa/approve/start')
  @Public()
  @HttpCode(200)
  @StrictThrottle()
  @ApiOperation({
    summary: 'Ask your other signed-in device to approve this sign-in',
    description: 'Needs the mfaToken of a sign-in that offered `approve`. A new request replaces a pending one. Returns the 2-digit number to show on this screen.',
  })
  @ApiOkResponse({ standardSchema: approveStartResultSchema })
  startLogin(@Body({ schema: approveStartSchema }) body: z.infer<typeof approveStartSchema>) {
    return this.challenges.startApproval(body.mfaToken, 'login');
  }

  @Post('mfa/approve/status')
  @Public()
  @HttpCode(200)
  @PollThrottle()
  @ApiOperation({
    summary: 'Check whether the other device answered',
    description: 'Poll every 2 seconds. Once approved this finishes the sign-in and returns the token pair, once. The 6-digit code goes to `POST /auth/mfa/verify` with method `approve`.',
  })
  @ApiOkResponse({ standardSchema: approveStatusResultSchema })
  async statusLogin(@Body({ schema: approveStatusSchema }) body: z.infer<typeof approveStatusSchema>, @Headers('x-device-id') deviceId: string | undefined) {
    const poll = await this.challenges.pollApproval(body.mfaToken, 'login');
    if (poll.status !== 'approved') return { ...poll, pollAfterSeconds: APPROVAL_POLL_AFTER_SECONDS };
    const { session, user } = await this.challenges.completeApproval(body.mfaToken, 'login');
    const tokens = await this.pipeline.finishMfaLogin(user.id, session, 'approve', body.rememberDevice, deviceInfo(deviceId));
    return { status: 'approved' as const, tokens };
  }

  @Post('step-up/approve/start')
  @HttpCode(200)
  @StrictThrottle()
  @Authenticated()
  @ApiOperation({ summary: 'Ask another signed-in device to approve a step-up', description: 'The asking session can never answer its own request.' })
  @ApiOkResponse({ standardSchema: approveStartResultSchema })
  startStepUp(@CurrentUser() user: AuthUser, @Body({ schema: stepUpApproveStartSchema }) body: z.infer<typeof stepUpApproveStartSchema>) {
    return this.stepUp.startApproval(user, body.mfaToken, body.action, body.summary);
  }

  @Post('step-up/approve/status')
  @HttpCode(200)
  @PollThrottle()
  @Authenticated()
  @ApiOperation({ summary: 'Check whether the other device answered a step-up', description: 'Once approved it returns the step-up token, once.' })
  @ApiOkResponse({ standardSchema: stepUpApproveStatusResultSchema })
  async statusStepUp(@CurrentUser() user: AuthUser, @Body({ schema: stepUpApproveSchema }) body: z.infer<typeof stepUpApproveSchema>) {
    const result = await this.stepUp.pollApproval(user, body.mfaToken);
    if ('stepUpToken' in result) return { status: result.status, stepUpToken: result.stepUpToken, stepUpExpiresInSeconds: result.expiresInSeconds };
    return { ...result, pollAfterSeconds: APPROVAL_POLL_AFTER_SECONDS };
  }

  @Get('approvals/pending')
  @Authenticated()
  @ApiOperation({
    summary: 'Sign-ins waiting for your answer',
    description: 'Only sessions that were verified with a second factor (or opened on a trusted device) see requests, and never their own. Includes the 6-digit code and three numbers to pick from.',
  })
  @ApiOkResponse({ standardSchema: pendingApprovalsSchema })
  async pending(@CurrentUser() user: AuthUser) {
    const now = new Date();
    return { items: await this.approvals.pendingFor(user, now), serverTime: now.toISOString() };
  }

  @Post('approvals/:id/approve')
  @HttpCode(200)
  @StrictThrottle()
  @Authenticated()
  @ApiOperation({ summary: 'Approve a sign-in', description: 'Needs the number the new device shows. A wrong number denies the request (409 `approval_number_mismatch`).' })
  @ApiOkResponse({ standardSchema: approvalDecisionResultSchema })
  @ApiNotFound('Request')
  approve(
    @CurrentUser() user: AuthUser,
    @Param('id', { schema: uuidSchema }) id: string,
    @Body({ schema: approvalDecisionSchema }) body: z.infer<typeof approvalDecisionSchema>,
    @Headers('x-device-id') deviceId: string | undefined,
  ) {
    return this.approvals.decide(user, id, 'approve', body.number, this.devices.hashDeviceId(deviceId));
  }

  @Post('approvals/:id/deny')
  @HttpCode(200)
  @StrictThrottle()
  @Authenticated()
  @ApiOperation({ summary: 'Deny a sign-in' })
  @ApiOkResponse({ standardSchema: approvalDecisionResultSchema })
  @ApiNotFound('Request')
  deny(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidSchema }) id: string, @Headers('x-device-id') deviceId: string | undefined) {
    return this.approvals.decide(user, id, 'deny', undefined, this.devices.hashDeviceId(deviceId));
  }

  @Post('approvals/:id/block')
  @HttpCode(200)
  @StrictThrottle()
  @Authenticated()
  @ApiOperation({ summary: 'Deny a sign-in and block the device it came from', description: 'The device can no longer sign in, also with the right password, until you unblock it.' })
  @ApiOkResponse({ standardSchema: approvalDecisionResultSchema })
  @ApiNotFound('Request')
  block(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidSchema }) id: string, @Headers('x-device-id') deviceId: string | undefined) {
    return this.approvals.decide(user, id, 'block', undefined, this.devices.hashDeviceId(deviceId));
  }
}
