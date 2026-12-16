import { Body, Controller, Delete, Get, Headers, HttpCode, Post } from '@nestjs/common';
import { CurrentUser, Public } from '@nestjs/authentication';
import {
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { z } from 'zod';
import { Authenticated } from '../access-control/access.policy.js';
import { ApiCommonErrors, errorResponseSchema } from '../common/http/error-response.js';
import { env } from '../config/env.js';
import { Feature } from '../settings/feature.js';
import type { AuthUser } from './auth-user.js';
import {
  changePasswordSchema,
  loginSchema,
  meSchema,
  mfaCodeSchema,
  mfaEnrollmentSchema,
  mfaStatusSchema,
  recoveryCodesSchema,
  refreshSchema,
  tokenPairSchema,
  type LoginInput,
} from './auth.schemas.js';
import { AuthService } from './auth.service.js';
import { deviceInfo } from './device-info.js';
import { RequireStepUp } from './step-up.js';

const StrictThrottle = () =>
  Throttle({ default: { limit: () => env().AUTH_THROTTLE_LIMIT, ttl: () => env().THROTTLE_TTL_MS } });

@ApiTags('Auth')
@ApiCommonErrors()
@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Post('login')
  @Public()
  @HttpCode(200)
  @Feature('auth.password')
  @StrictThrottle()
  @ApiOperation({
    summary: 'Sign in with email and password',
    description:
      'Returns an access token and a single-use refresh token. When a second factor is needed the answer is 401 with ' +
      'errorCode mfa_required, an mfaToken and the methods to offer: continue with POST /auth/mfa/challenge and POST /auth/mfa/verify. ' +
      'Send a stable X-Device-Id to recognise this device. Repeated failures lock the account temporarily.',
  })
  @ApiOkResponse({ standardSchema: tokenPairSchema })
  @ApiUnauthorizedResponse({ description: 'Invalid credentials, or a second factor is required', standardSchema: errorResponseSchema })
  login(@Body({ schema: loginSchema }) body: LoginInput, @Headers('x-device-id') deviceId: string | undefined) {
    return this.auth.login(body, deviceInfo(deviceId));
  }

  @Post('refresh')
  @Public()
  @HttpCode(200)
  @StrictThrottle()
  @ApiOperation({
    summary: 'Rotate a refresh token',
    description: 'Each refresh token works once. Reusing one revokes its whole token family (theft detection).',
  })
  @ApiOkResponse({ standardSchema: tokenPairSchema })
  @ApiUnauthorizedResponse({ description: 'Invalid, expired or reused refresh token', standardSchema: errorResponseSchema })
  refresh(@Body({ schema: refreshSchema }) body: z.infer<typeof refreshSchema>) {
    return this.auth.refresh(body.refreshToken);
  }

  @Post('logout')
  @Public()
  @HttpCode(204)
  @StrictThrottle()
  @ApiOperation({ summary: 'Sign out this device', description: 'Revokes the refresh token family. Always 204 (RFC 7009).' })
  @ApiNoContentResponse({ description: 'Signed out' })
  logout(@Body({ schema: refreshSchema }) body: z.infer<typeof refreshSchema>) {
    return this.auth.logout(body.refreshToken);
  }

  @Post('logout-all')
  @HttpCode(204)
  @Authenticated()
  @ApiOperation({ summary: 'Sign out everywhere', description: 'Revokes every refresh token and every issued access token.' })
  @ApiNoContentResponse({ description: 'Signed out everywhere' })
  logoutAll(@CurrentUser() user: AuthUser) {
    return this.auth.logoutEverywhere(user);
  }

  @Get('me')
  @Authenticated()
  @ApiOperation({ summary: 'The signed-in user, roles and effective grants' })
  @ApiOkResponse({ standardSchema: meSchema })
  me(@CurrentUser() user: AuthUser) {
    return this.auth.me(user);
  }

  @Post('change-password')
  @HttpCode(204)
  @StrictThrottle()
  @Authenticated()
  @RequireStepUp('sensitive')
  @ApiOperation({ summary: 'Change your password', description: 'Ends every session; sign in again afterwards.' })
  @ApiNoContentResponse({ description: 'Password changed' })
  @ApiConflictResponse({ description: 'The password contains the email or name', standardSchema: errorResponseSchema })
  changePassword(@CurrentUser() user: AuthUser, @Body({ schema: changePasswordSchema }) body: z.infer<typeof changePasswordSchema>) {
    return this.auth.changePassword(user, body.currentPassword, body.newPassword);
  }

  @Get('mfa')
  @Authenticated()
  @ApiOperation({ summary: 'MFA status' })
  @ApiOkResponse({ standardSchema: mfaStatusSchema })
  mfaStatus(@CurrentUser() user: AuthUser) {
    return this.auth.mfaStatus(user);
  }

  @Post('mfa/enroll')
  @StrictThrottle()
  @Authenticated()
  @RequireStepUp('sensitive', { bootstrap: true })
  @ApiOperation({ summary: 'Start TOTP enrollment', description: 'Scan the URI, then confirm with a code.' })
  @ApiCreatedResponse({ standardSchema: mfaEnrollmentSchema })
  @ApiConflictResponse({ description: 'MFA is already enabled', standardSchema: errorResponseSchema })
  enrollMfa(@CurrentUser() user: AuthUser) {
    return this.auth.enrollMfa(user);
  }

  @Post('mfa/confirm')
  @HttpCode(200)
  @StrictThrottle()
  @Authenticated()
  @RequireStepUp('sensitive', { bootstrap: true })
  @ApiOperation({ summary: 'Confirm TOTP enrollment', description: 'Returns recovery codes, shown only once.' })
  @ApiOkResponse({ standardSchema: recoveryCodesSchema })
  confirmMfa(@CurrentUser() user: AuthUser, @Body({ schema: mfaCodeSchema }) body: z.infer<typeof mfaCodeSchema>) {
    return this.auth.confirmMfa(user, body.code);
  }

  @Post('mfa/recovery-codes')
  @HttpCode(200)
  @StrictThrottle()
  @Authenticated()
  @RequireStepUp('sensitive', { force: true })
  @ApiOperation({ summary: 'Regenerate recovery codes', description: 'Needs a step-up token (X-Step-Up).' })
  @ApiOkResponse({ standardSchema: recoveryCodesSchema })
  regenerateRecoveryCodes(@CurrentUser() user: AuthUser) {
    return this.auth.regenerateRecoveryCodes(user);
  }

  @Delete('mfa')
  @HttpCode(204)
  @StrictThrottle()
  @Authenticated()
  @RequireStepUp('sensitive', { force: true })
  @ApiOperation({ summary: 'Disable the authenticator app', description: 'Needs a step-up token (X-Step-Up).' })
  @ApiNoContentResponse({ description: 'MFA disabled' })
  disableMfa(@CurrentUser() user: AuthUser) {
    return this.auth.disableMfa(user);
  }
}
