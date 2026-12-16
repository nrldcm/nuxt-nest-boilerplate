import { Body, Controller, Delete, Get, Headers, HttpCode, Param, Post, Query } from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { ApiHeader, ApiNoContentResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { z } from 'zod';
import { Authenticated } from '../../access-control/access.policy.js';
import { ApiCommonErrors, ApiConflict, ApiNotFound } from '../../common/http/error-response.js';
import type { AuthUser } from '../auth-user.js';
import { RequireStepUp, StepUpService } from '../step-up.js';
import {
  heartbeatSchema,
  listSessionsQuerySchema,
  revokeOthersResultSchema,
  sessionIdSchema,
  sessionListSchema,
  type ListSessionsQuery,
} from './sessions.schemas.js';
import { SessionsService } from './sessions.service.js';

@ApiTags('Sessions')
@ApiCommonErrors()
@Controller('auth/sessions')
export class SessionsController {
  constructor(
    private readonly sessions: SessionsService,
    private readonly stepUp: StepUpService,
  ) {}

  @Get()
  @Authenticated()
  @ApiOperation({
    summary: 'Your sessions',
    description:
      'Every sign-in that is still open, the current one first, with its derived status (active, idle, offline), browser, IP and approximate location. ' +
      'With `include=ended` the sessions that ended in the last 30 days follow, newest first; page through them with `cursor`.',
  })
  @ApiOkResponse({ standardSchema: sessionListSchema })
  list(@CurrentUser() user: AuthUser, @Query({ schema: listSessionsQuerySchema }) query: ListSessionsQuery) {
    return this.sessions.list(user.id, {
      includeEnded: query.include === 'ended',
      cursor: query.cursor,
      limit: query.limit,
      currentSessionId: user.sessionId,
    });
  }

  @Post('heartbeat')
  @HttpCode(204)
  @Authenticated()
  @ApiOperation({
    summary: 'Report that this session is alive',
    description: 'Sent by the web server every 30 s while a tab is visible. Writes are throttled to one per session every 15 s.',
  })
  @ApiNoContentResponse({ description: 'Recorded' })
  heartbeat(@CurrentUser() user: AuthUser, @Body({ schema: heartbeatSchema }) body: z.infer<typeof heartbeatSchema>) {
    return this.sessions.heartbeat(user, body.active);
  }

  @Post('revoke-others')
  @HttpCode(200)
  @Authenticated()
  @RequireStepUp('sensitive')
  @ApiOperation({ summary: 'Sign out every other session', description: 'Keeps the current session. Needs a step-up token when the policy asks for one.' })
  @ApiOkResponse({ standardSchema: revokeOthersResultSchema })
  @ApiConflict('The access token has no session to keep')
  revokeOthers(@CurrentUser() user: AuthUser) {
    return this.sessions.revokeOthers(user);
  }

  @Delete(':id')
  @HttpCode(204)
  @Authenticated()
  @ApiHeader({ name: 'X-Step-Up', required: false, description: 'Step-up token for the `sensitive` context. Not needed to end the current session.' })
  @ApiOperation({
    summary: 'End one of your sessions',
    description: 'Its access tokens stop working within seconds and its refresh token at once. Another session needs a step-up token when the policy asks for one.',
  })
  @ApiNoContentResponse({ description: 'Session ended' })
  @ApiNotFound('Session')
  async revoke(
    @CurrentUser() user: AuthUser,
    @Param('id', { schema: sessionIdSchema }) id: string,
    @Headers('x-step-up') stepUpToken: string | undefined,
  ) {
    if (id !== user.sessionId) await this.stepUp.assert(user, stepUpToken, 'sensitive');
    await this.sessions.revokeOwn(user, id);
  }
}
