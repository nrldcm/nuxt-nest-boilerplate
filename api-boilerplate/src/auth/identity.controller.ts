import { Body, Controller, Delete, Get, Header, Headers, HttpCode, Param, Patch, Post, Put, UseFilters } from '@nestjs/common';
import { CurrentUser, Public } from '@nestjs/authentication';
import { ApiNoContentResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { z } from 'zod';
import { Authenticated } from '../access-control/access.policy.js';
import { ApiCommonErrors, ApiNotFound } from '../common/http/error-response.js';
import { uuidSchema } from '../common/http/pagination.js';
import { env } from '../config/env.js';
import { Feature } from '../settings/feature.js';
import type { AuthUser } from './auth-user.js';
import { InAppAuthenticatorService } from './inapp-authenticator.service.js';
import { ContactVerificationService } from './contact-verification.service.js';
import { DevicesService } from './devices.service.js';
import { deviceInfo } from './device-info.js';
import { tokenPairSchema } from './auth.schemas.js';
import {
  deviceListSchema,
  deviceSchema,
  emailChangeStartResultSchema,
  emailChangeStartSchema,
  emailChangeVerifyResultSchema,
  emailChangeVerifySchema,
  emailVerifySchema,
  inappAuthenticatorCodeSchema,
  inappAuthenticatorStateSchema,
  inappAuthenticatorUpdateSchema,
  mfaChallengeResultSchema,
  mfaChallengeSchema,
  mfaVerifySchema,
  phoneStartResultSchema,
  phoneStartSchema,
  phoneVerifyResultSchema,
  phoneVerifySchema,
  renameDeviceSchema,
  securitySettingsSchema,
  securitySettingsUpdateSchema,
  stepUpStartResultSchema,
  stepUpStartSchema,
  stepUpVerifyResultSchema,
  stepUpVerifySchema,
} from './identity.schemas.js';
import { LoginPipeline } from './login-pipeline.service.js';
import { MfaChallengeService } from './mfa-challenge.service.js';
import { RateLimitedFilter } from './rate-limited.exception.js';
import { SecuritySettingsService } from './security-settings.service.js';
import { RequireStepUp, StepUpService } from './step-up.js';

const StrictThrottle = () =>
  Throttle({ default: { limit: () => env().AUTH_THROTTLE_LIMIT, ttl: () => env().THROTTLE_TTL_MS } });

@ApiTags('Auth')
@ApiCommonErrors()
@UseFilters(RateLimitedFilter)
@Controller('auth')
export class IdentityController {
  constructor(
    private readonly challenges: MfaChallengeService,
    private readonly pipeline: LoginPipeline,
    private readonly stepUp: StepUpService,
    private readonly devices: DevicesService,
    private readonly security: SecuritySettingsService,
    private readonly contact: ContactVerificationService,
    private readonly inapp: InAppAuthenticatorService,
  ) {}

  @Post('mfa/challenge')
  @Public()
  @HttpCode(200)
  @StrictThrottle()
  @ApiOperation({
    summary: 'Send a sign-in code by SMS or email',
    description: 'Needs the mfaToken from the 401 `mfa_required` login response. 60 seconds between sends, then 429 `otp_cooldown`.',
  })
  @ApiOkResponse({ standardSchema: mfaChallengeResultSchema })
  challenge(@Body({ schema: mfaChallengeSchema }) body: z.infer<typeof mfaChallengeSchema>) {
    return this.challenges.challenge(body.mfaToken, body.method);
  }

  @Post('mfa/verify')
  @Public()
  @HttpCode(200)
  @StrictThrottle()
  @ApiOperation({
    summary: 'Finish a sign-in with a second factor',
    description: 'Returns the token pair. Five wrong tries end the mfaToken; wrong tries also count toward the account lockout.',
  })
  @ApiOkResponse({ standardSchema: tokenPairSchema })
  async verify(
    @Body({ schema: mfaVerifySchema }) body: z.infer<typeof mfaVerifySchema>,
    @Headers('x-device-id') deviceId: string | undefined,
  ) {
    const { session, user, method } = await this.challenges.verifyFactor(body.mfaToken, body.method, body.code, 'login');
    const tokens = await this.pipeline.finishMfaLogin(user.id, session, method, body.rememberDevice, deviceInfo(deviceId));
    return tokens;
  }

  @Post('step-up/start')
  @HttpCode(200)
  @StrictThrottle()
  @Authenticated()
  @ApiOperation({
    summary: 'Start a step-up check',
    description: 'Returns an mfaToken and the methods to offer, or `stepUpToken: null` when the policy does not ask for one in this context.',
  })
  @ApiOkResponse({ standardSchema: stepUpStartResultSchema })
  startStepUp(@CurrentUser() user: AuthUser, @Body({ schema: stepUpStartSchema }) body: z.infer<typeof stepUpStartSchema>) {
    return this.stepUp.start(user, body.context, body.action);
  }

  @Post('step-up/verify')
  @HttpCode(200)
  @StrictThrottle()
  @Authenticated()
  @ApiOperation({
    summary: 'Complete a step-up check',
    description: 'Returns a 5-minute stepUpToken bound to you, the context and this session. Send it in `X-Step-Up`.',
  })
  @ApiOkResponse({ standardSchema: stepUpVerifyResultSchema })
  verifyStepUp(@CurrentUser() user: AuthUser, @Body({ schema: stepUpVerifySchema }) body: z.infer<typeof stepUpVerifySchema>) {
    return this.stepUp.verify(user, body.mfaToken, body.method, body.code);
  }

  @Post('step-up/challenge')
  @HttpCode(200)
  @StrictThrottle()
  @Authenticated()
  @ApiOperation({ summary: 'Send a step-up code by SMS or email' })
  @ApiOkResponse({ standardSchema: mfaChallengeResultSchema })
  challengeStepUp(@Body({ schema: mfaChallengeSchema }) body: z.infer<typeof mfaChallengeSchema>) {
    return this.challenges.challenge(body.mfaToken, body.method);
  }

  @Get('devices')
  @Authenticated()
  @ApiOperation({ summary: 'Your known devices' })
  @ApiOkResponse({ standardSchema: deviceListSchema })
  listDevices(@CurrentUser() user: AuthUser, @Headers('x-device-id') deviceId: string | undefined) {
    return this.devices.list(user.id, this.devices.hashDeviceId(deviceId));
  }

  @Patch('devices/:id')
  @Authenticated()
  @ApiOperation({ summary: 'Rename a device', description: 'Your own devices only. `name: null` goes back to the detected name.' })
  @ApiOkResponse({ standardSchema: deviceSchema })
  @ApiNotFound('Device')
  renameDevice(
    @CurrentUser() user: AuthUser,
    @Param('id', { schema: uuidSchema }) id: string,
    @Body({ schema: renameDeviceSchema }) body: z.infer<typeof renameDeviceSchema>,
    @Headers('x-device-id') deviceId: string | undefined,
  ) {
    return this.devices.rename(user.id, id, body.name, this.devices.hashDeviceId(deviceId));
  }

  @Post('devices/:id/block')
  @HttpCode(204)
  @Authenticated()
  @ApiOperation({ summary: 'Block a device', description: 'Ends its sessions and refuses later sign-ins from it, also with the right password. Not for the device in use (409).' })
  @ApiNoContentResponse({ description: 'Blocked' })
  @ApiNotFound('Device')
  async blockDevice(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidSchema }) id: string, @Headers('x-device-id') deviceId: string | undefined) {
    await this.devices.block(user.id, id, this.devices.hashDeviceId(deviceId));
  }

  @Delete('devices/:id/block')
  @HttpCode(204)
  @Authenticated()
  @RequireStepUp('sensitive')
  @ApiOperation({ summary: 'Unblock a device' })
  @ApiNoContentResponse({ description: 'Unblocked' })
  @ApiNotFound('Device')
  async unblockDevice(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidSchema }) id: string) {
    await this.devices.unblock(user.id, id);
  }

  @Delete('devices/:id/trust')
  @HttpCode(204)
  @Authenticated()
  @ApiOperation({ summary: 'Stop trusting a device', description: 'The device stays signed in. Its next sign-in asks for a verification code again.' })
  @ApiNoContentResponse({ description: 'No longer trusted' })
  @ApiNotFound('Device')
  async untrustDevice(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidSchema }) id: string) {
    await this.devices.untrust(user.id, id);
  }

  @Delete('devices/:id')
  @HttpCode(204)
  @Authenticated()
  @ApiOperation({
    summary: 'Forget a device and end its sessions',
    description: 'Untrusts the device and ends every session that was signed in from it: its refresh tokens stop at once and its access tokens within seconds.',
  })
  @ApiNoContentResponse({ description: 'Device revoked' })
  @ApiNotFound('Device')
  async revokeDevice(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidSchema }) id: string) {
    await this.devices.revoke(user.id, id);
  }

  @Get('security-settings')
  @Authenticated()
  @ApiOperation({ summary: 'Your sign-in methods, alerts and notification delivery choices' })
  @ApiOkResponse({ standardSchema: securitySettingsSchema })
  securitySettings(@CurrentUser() user: AuthUser) {
    return this.security.get(user);
  }

  @Put('security-settings')
  @Authenticated()
  @ApiOperation({ summary: 'Update method order, new-device alerts and notification delivery' })
  @ApiOkResponse({ standardSchema: securitySettingsSchema })
  updateSecuritySettings(
    @CurrentUser() user: AuthUser,
    @Body({ schema: securitySettingsUpdateSchema }) body: z.infer<typeof securitySettingsUpdateSchema>,
  ) {
    return this.security.update(user, body);
  }

  @Put('in-app-authenticator')
  @StrictThrottle()
  @Authenticated()
  @ApiOperation({
    summary: 'Turn the in-app authenticator on or off',
    description: 'Turning it on needs a step-up token (X-Step-Up) even when the policy does not ask for one. Turning it off needs none. Not for apps.',
  })
  @ApiOkResponse({ standardSchema: inappAuthenticatorStateSchema })
  async setInappAuthenticator(
    @CurrentUser() user: AuthUser,
    @Body({ schema: inappAuthenticatorUpdateSchema }) body: z.infer<typeof inappAuthenticatorUpdateSchema>,
    @Headers('x-step-up') stepUpToken: string | undefined,
  ) {
    // Turning it on is a real check, even when the policy asks for none, and refuses someone with nothing to verify with.
    if (body.enabled) await this.stepUp.assert(user, stepUpToken, 'sensitive', { force: true, strict: true });
    return this.inapp.setEnabled(user, body.enabled);
  }

  @Get('in-app-authenticator/code')
  @Header('Cache-Control', 'no-store')
  @Throttle({ default: { limit: () => Math.max(env().AUTH_THROTTLE_LIMIT, 60), ttl: () => env().THROTTLE_TTL_MS } })
  @Authenticated()
  @ApiOperation({
    summary: 'The verification code this session shows now',
    description: 'Only a session that was verified with a second factor (or opened on a trusted device) gets a code. It confirms a sign-in on another device or an action another session asked for, never this one. Not for apps.',
  })
  @ApiOkResponse({ standardSchema: inappAuthenticatorCodeSchema })
  inappAuthenticatorCode(@CurrentUser() user: AuthUser) {
    return this.inapp.show(user);
  }

  @Post('phone')
  @HttpCode(200)
  @StrictThrottle()
  @Authenticated()
  @Feature('mfa.sms')
  @RequireStepUp('sensitive', { bootstrap: true })
  @ApiOperation({ summary: 'Add or change your phone number', description: 'Sends a code to the new number; confirm it with POST /auth/phone/verify.' })
  @ApiOkResponse({ standardSchema: phoneStartResultSchema })
  startPhone(@CurrentUser() user: AuthUser, @Body({ schema: phoneStartSchema }) body: z.infer<typeof phoneStartSchema>) {
    return this.contact.startPhone(user, body.phone);
  }

  @Post('phone/verify')
  @HttpCode(200)
  @StrictThrottle()
  @Authenticated()
  @ApiOperation({ summary: 'Confirm the code sent to the new phone number' })
  @ApiOkResponse({ standardSchema: phoneVerifyResultSchema })
  verifyPhone(@CurrentUser() user: AuthUser, @Body({ schema: phoneVerifySchema }) body: z.infer<typeof phoneVerifySchema>) {
    return this.contact.verifyPhone(user, body.code);
  }

  @Post('email/change')
  @HttpCode(200)
  @StrictThrottle()
  @Authenticated()
  @RequireStepUp('sensitive', { bootstrap: true })
  @ApiOperation({ summary: 'Change your email address', description: 'Sends a code to the new address; confirm it with POST /auth/email/change/verify.' })
  @ApiOkResponse({ standardSchema: emailChangeStartResultSchema })
  startEmailChange(@CurrentUser() user: AuthUser, @Body({ schema: emailChangeStartSchema }) body: z.infer<typeof emailChangeStartSchema>) {
    return this.contact.startEmail(user, body.email);
  }

  @Post('email/change/verify')
  @HttpCode(200)
  @StrictThrottle()
  @Authenticated()
  @ApiOperation({ summary: 'Confirm the code sent to the new email address' })
  @ApiOkResponse({ standardSchema: emailChangeVerifyResultSchema })
  verifyEmailChange(@CurrentUser() user: AuthUser, @Body({ schema: emailChangeVerifySchema }) body: z.infer<typeof emailChangeVerifySchema>) {
    return this.contact.verifyEmailChange(user, body.email, body.code);
  }

  @Post('email/verify')
  @Public()
  @HttpCode(204)
  @StrictThrottle()
  @ApiOperation({ summary: 'Confirm an email address with the link token', description: 'The token works once and expires after 24 hours.' })
  @ApiNoContentResponse({ description: 'Email verified' })
  async verifyEmail(@Body({ schema: emailVerifySchema }) body: z.infer<typeof emailVerifySchema>) {
    await this.contact.verifyEmail(body.token);
  }

  @Post('email/resend-verification')
  @HttpCode(204)
  @StrictThrottle()
  @Authenticated()
  @ApiOperation({ summary: 'Send the verification email again', description: 'At most 3 an hour. Does nothing when already verified.' })
  @ApiNoContentResponse({ description: 'Sent, or nothing to do' })
  async resendVerification(@CurrentUser() user: AuthUser) {
    await this.contact.resend(user);
  }
}
