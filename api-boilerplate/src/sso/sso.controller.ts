import { Body, Controller, Get, Headers, HttpCode, Post } from '@nestjs/common';
import { CurrentUser, Public } from '@nestjs/authentication';
import { ApiCreatedResponse, ApiNoContentResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Authenticated } from '../access-control/access.policy.js';
import type { AuthUser } from '../auth/auth-user.js';
import { ApiCommonErrors } from '../common/http/error-response.js';
import { Feature } from '../settings/feature.js';
import { AppNotificationsService } from './app-notifications.service.js';
import { SsoService } from './sso.service.js';
import {
  appNotificationResultSchema,
  appNotificationSchema,
  authorizeCheckResponseSchema,
  authorizeRequestSchema,
  authorizeResponseSchema,
  endSessionRequestSchema,
  endSessionResponseSchema,
  revokeRequestSchema,
  tokenRequestSchema,
  tokenResponseSchema,
  userinfoRequestSchema,
  type AppNotificationInput,
  type AuthorizeRequest,
  type EndSessionRequest,
  type RevokeRequest,
  type TokenRequest,
} from './sso.schemas.js';

const PROTOCOL_NOTE =
  'Called by the web app (BFF), which serves the public /oauth2 endpoints of the issuer. ' +
  'Errors carry the OAuth error code in errorCode, and redirect: true when it may be sent back to the redirect_uri.';

/** The provider side of single sign-on. Apps never call these directly: they use the issuer's /oauth2 endpoints. */
@ApiTags('Single sign-on')
@ApiCommonErrors()
@Controller('sso')
export class SsoController {
  constructor(
    private readonly sso: SsoService,
    private readonly appNotifications: AppNotificationsService,
  ) {}

  @Get('metadata')
  @Public()
  @ApiOperation({ summary: 'OpenID Provider metadata', description: 'Served as /.well-known/openid-configuration by the issuer.' })
  metadata() {
    return this.sso.metadata();
  }

  @Get('jwks')
  @Public()
  @ApiOperation({ summary: 'Public keys that verify ID tokens (JWKS)' })
  jwks() {
    return this.sso.jwks();
  }

  @Post('authorize/check')
  @Public()
  @HttpCode(200)
  @Feature('auth.sso')
  @ApiOperation({ summary: 'Validate an authorization request before the user signs in', description: PROTOCOL_NOTE })
  @ApiOkResponse({ standardSchema: authorizeCheckResponseSchema })
  check(@Body({ schema: authorizeRequestSchema }) body: AuthorizeRequest) {
    return this.sso.checkForDisplay(body);
  }

  @Post('authorize')
  @HttpCode(200)
  @Authenticated()
  @Feature('auth.sso')
  @ApiOperation({ summary: 'Issue an authorization code for the signed-in user', description: PROTOCOL_NOTE })
  @ApiOkResponse({ standardSchema: authorizeResponseSchema })
  authorize(@CurrentUser() actor: AuthUser, @Body({ schema: authorizeRequestSchema }) body: AuthorizeRequest) {
    return this.sso.authorize(actor, body);
  }

  @Post('token')
  @Public()
  @HttpCode(200)
  @Feature('auth.sso')
  @ApiOperation({ summary: 'Token endpoint: authorization_code and refresh_token grants', description: PROTOCOL_NOTE })
  @ApiOkResponse({ standardSchema: tokenResponseSchema })
  token(@Body({ schema: tokenRequestSchema }) body: TokenRequest) {
    return this.sso.token(body);
  }

  @Post('userinfo')
  @Public()
  @HttpCode(200)
  @Feature('auth.sso')
  @ApiOperation({ summary: 'Userinfo: the claims an app access token may see', description: PROTOCOL_NOTE })
  userinfo(@Body({ schema: userinfoRequestSchema }) body: { accessToken: string }) {
    return this.sso.userinfo(body.accessToken);
  }

  @Post('revoke')
  @Public()
  @HttpCode(204)
  @Feature('auth.sso')
  @ApiOperation({ summary: 'Revoke an app refresh or access token (RFC 7009)', description: PROTOCOL_NOTE })
  @ApiNoContentResponse({ description: 'Revoked, or already invalid' })
  revoke(@Body({ schema: revokeRequestSchema }) body: RevokeRequest) {
    return this.sso.revoke(body);
  }

  @Post('end-session')
  @Public()
  @HttpCode(200)
  @ApiOperation({ summary: 'RP-initiated logout: end the app session and pick the post-logout redirect', description: PROTOCOL_NOTE })
  @ApiOkResponse({ standardSchema: endSessionResponseSchema })
  endSession(@Body({ schema: endSessionRequestSchema }) body: EndSessionRequest) {
    return this.sso.endSession(body);
  }

  @Post('notifications')
  @Public()
  @HttpCode(201)
  @Feature('auth.sso')
  @ApiOperation({
    summary: 'Send an in-app message from an app to a person who uses it',
    description:
      'For an app registered with the `notifications` scope. Send the app access token as a bearer token. The message is labelled with the app\'s registered name, ' +
      'has the category `app`, is plain text (no links) and is never critical. Limited per app and per person per hour. The person is the one the token is for, or someone who signed in to this app before (`to`).',
  })
  @ApiCreatedResponse({ standardSchema: appNotificationResultSchema })
  notify(@Headers('authorization') authorization: string | undefined, @Body({ schema: appNotificationSchema }) body: AppNotificationInput) {
    return this.appNotifications.send(/^Bearer (\S+)$/.exec(authorization ?? '')?.[1], body);
  }
}
