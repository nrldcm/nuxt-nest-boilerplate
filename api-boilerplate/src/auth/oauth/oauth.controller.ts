import { Body, Controller, Delete, Get, Headers, HttpCode, Param, Post, Res } from '@nestjs/common';
import { Authenticate, CurrentUser, Public } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import { ApiBearerAuth, ApiNoContentResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { Authenticated } from '../../access-control/access.policy.js';
import { ApiCommonErrors, ApiNotFound } from '../../common/http/error-response.js';
import { uuidSchema } from '../../common/http/pagination.js';
import { env } from '../../config/env.js';
import type { AuthUser } from '../auth-user.js';
import { deviceInfo } from '../device-info.js';
import { StepUpPort } from '../identity-ports.js';
import { OAuthService } from './oauth.service.js';
import {
  authorizationUrlSchema,
  identitiesSchema,
  oauthCallbackSchema,
  oauthProvidersSchema,
  oauthStartSchema,
  providerParamSchema,
  type OAuthCallbackInput,
  type OAuthStartInput,
} from './oauth.schemas.js';
import type { OAuthProvider } from './oauth.providers.js';

const StrictThrottle = () =>
  Throttle({ default: { limit: () => env().AUTH_THROTTLE_LIMIT, ttl: () => env().THROTTLE_TTL_MS } });

@ApiTags('Auth')
@ApiCommonErrors()
@Controller('auth')
export class OAuthController {
  constructor(
    private readonly oauth: OAuthService,
    private readonly stepUp: StepUpPort,
  ) {}

  @Get('oauth/providers')
  @Public()
  @ApiOperation({ summary: 'Social sign-in providers that are configured and switched on' })
  @ApiOkResponse({ standardSchema: oauthProvidersSchema })
  async providers() {
    return { providers: await this.oauth.enabledProviders() };
  }

  @Post('oauth/:provider/start')
  @HttpCode(200)
  @StrictThrottle()
  @Authenticate({ optional: true })
  @Can.Anyone()
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Start a social sign-in or account link',
    description:
      'redirectUri must exactly match OAUTH_REDIRECT_URIS. Uses PKCE S256, a single-use hashed state and, for Google, an OIDC nonce. ' +
      'intent "link" needs a signed-in user and a step-up token in X-Step-Up.',
  })
  @ApiOkResponse({ standardSchema: authorizationUrlSchema })
  start(
    @Param('provider', { schema: providerParamSchema }) provider: OAuthProvider,
    @Body({ schema: oauthStartSchema }) body: OAuthStartInput,
    @CurrentUser() actor: AuthUser | null,
    @Headers('x-step-up') stepUpToken: string | undefined,
  ) {
    return this.oauth.start(provider, body, actor ?? null, stepUpToken);
  }

  @Post('oauth/:provider/callback')
  @Public()
  @StrictThrottle()
  @ApiOperation({
    summary: 'Finish a social sign-in or account link',
    description:
      'Known identity: the usual login response (a token pair, or 401 mfa_required). Unknown identity whose verified email belongs to an account: ' +
      '409 link_required, never an automatic link. Otherwise a pending sign-up is created: 202 pending_approval.',
  })
  async callback(
    @Param('provider', { schema: providerParamSchema }) provider: OAuthProvider,
    @Body({ schema: oauthCallbackSchema }) body: OAuthCallbackInput,
    @Headers('x-device-id') deviceId: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ) {
    const outcome = await this.oauth.callback(provider, body, deviceInfo(deviceId));
    if (outcome.kind === 'pending_approval') {
      response.status(202);
      return { errorCode: 'pending_approval', message: 'Your account is waiting for approval' };
    }
    response.status(200);
    return outcome.kind === 'linked' ? { linked: true, identity: outcome.identity } : outcome.result;
  }

  @Get('identities')
  @Authenticated()
  @ApiOperation({ summary: 'Linked social accounts' })
  @ApiOkResponse({ standardSchema: identitiesSchema })
  identities(@CurrentUser() user: AuthUser) {
    return this.oauth.listIdentities(user.id);
  }

  @Delete('identities/:id')
  @HttpCode(204)
  @StrictThrottle()
  @Authenticated()
  @ApiOperation({
    summary: 'Unlink a social account',
    description: 'Needs a step-up token. Refused when it is the only way to sign in.',
  })
  @ApiNoContentResponse({ description: 'Unlinked' })
  @ApiNotFound('Linked account')
  async unlink(
    @CurrentUser() user: AuthUser,
    @Param('id', { schema: uuidSchema }) id: string,
    @Headers('x-step-up') stepUpToken: string | undefined,
  ) {
    await this.stepUp.assert(user, stepUpToken, 'sensitive');
    await this.oauth.unlink(user, id);
  }
}
