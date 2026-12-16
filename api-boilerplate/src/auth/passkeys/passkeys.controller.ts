import { Body, Controller, Delete, Get, Headers, HttpCode, Param, Patch, Post, UseFilters } from '@nestjs/common';
import { CurrentUser, Public } from '@nestjs/authentication';
import { ApiNoContentResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { z } from 'zod';
import { Authenticated } from '../../access-control/access.policy.js';
import { ApiCommonErrors, ApiConflict, ApiNotFound } from '../../common/http/error-response.js';
import { uuidSchema } from '../../common/http/pagination.js';
import { env } from '../../config/env.js';
import { Feature, FeatureDisabledException } from '../../settings/feature.js';
import { SettingsService } from '../../settings/settings.service.js';
import { tokenPairSchema } from '../auth.schemas.js';
import type { AuthUser } from '../auth-user.js';
import { deviceInfo } from '../device-info.js';
import { stepUpVerifyResultSchema } from '../identity.schemas.js';
import { LoginPipeline } from '../login-pipeline.service.js';
import { MfaChallengeService } from '../mfa-challenge.service.js';
import { RateLimitedFilter } from '../rate-limited.exception.js';
import { RequireStepUp, StepUpService } from '../step-up.js';
import { PasskeyLoginService } from './passkey-login.service.js';
import {
  asAuthentication,
  asRegistration,
  mfaPasskeyOptionsResultSchema,
  mfaPasskeyOptionsSchema,
  mfaPasskeyVerifySchema,
  passkeyListSchema,
  passkeyLoginOptionsResultSchema,
  passkeyLoginSchema,
  passkeyRegisterOptionsResultSchema,
  passkeyRegisterSchema,
  passkeyRenameSchema,
  passkeyViewSchema,
  stepUpPasskeyVerifySchema,
} from './passkeys.schemas.js';
import { PasskeysService } from './passkeys.service.js';

const StrictThrottle = () => Throttle({ default: { limit: () => env().AUTH_THROTTLE_LIMIT, ttl: () => env().THROTTLE_TTL_MS } });

@ApiTags('Passkeys')
@ApiCommonErrors()
@UseFilters(RateLimitedFilter)
@Controller('auth')
export class PasskeysController {
  constructor(
    private readonly passkeys: PasskeysService,
    private readonly login: PasskeyLoginService,
    private readonly challenges: MfaChallengeService,
    private readonly pipeline: LoginPipeline,
    private readonly stepUp: StepUpService,
    private readonly settings: SettingsService,
  ) {}

  // ---- your passkeys --------------------------------------------------------------------------------------------

  @Get('passkeys')
  @Authenticated()
  @ApiOperation({ summary: 'Your passkeys', description: 'Name, when it was added and last used, and whether it syncs between devices.' })
  @ApiOkResponse({ standardSchema: passkeyListSchema })
  async list(@CurrentUser() user: AuthUser) {
    return { items: await this.passkeys.list(user.id) };
  }

  @Post('passkeys/register/options')
  @HttpCode(200)
  @StrictThrottle()
  @Authenticated()
  @RequireStepUp('sensitive', { bootstrap: true, force: true })
  @ApiOperation({
    summary: 'Start adding a passkey',
    description: 'Needs a step-up token (X-Step-Up). Returns the options for `startRegistration()` of @simplewebauthn/browser; answer with `POST /auth/passkeys/register/verify` within 2 minutes.',
  })
  @ApiOkResponse({ standardSchema: passkeyRegisterOptionsResultSchema })
  @ApiConflict('The limit of passkeys is reached')
  async registerOptions(@CurrentUser() user: AuthUser) {
    await this.assertPasskeysAllowed();
    return { options: await this.passkeys.registrationOptions(user, `${user.firstName} ${user.lastName}`.trim() || user.email) };
  }

  @Post('passkeys/register/verify')
  @HttpCode(201)
  @StrictThrottle()
  @Authenticated()
  @ApiOperation({ summary: 'Finish adding a passkey', description: 'Checks the answer of the device against the options, once. The origin and the domain are checked against the server settings.' })
  @ApiOkResponse({ standardSchema: passkeyViewSchema })
  @ApiConflict('The passkey is already saved')
  async registerVerify(@CurrentUser() user: AuthUser, @Body({ schema: passkeyRegisterSchema }) body: z.infer<typeof passkeyRegisterSchema>) {
    await this.assertPasskeysAllowed();
    return this.passkeys.finishRegistration(user, body.name, asRegistration(body.response));
  }

  @Patch('passkeys/:id')
  @HttpCode(200)
  @Authenticated()
  @ApiOperation({ summary: 'Rename a passkey' })
  @ApiOkResponse({ standardSchema: passkeyViewSchema })
  @ApiNotFound('Passkey')
  rename(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidSchema }) id: string, @Body({ schema: passkeyRenameSchema }) body: z.infer<typeof passkeyRenameSchema>) {
    return this.passkeys.rename(user.id, id, body.name);
  }

  @Delete('passkeys/:id')
  @HttpCode(204)
  @StrictThrottle()
  @Authenticated()
  @RequireStepUp('sensitive', { force: true })
  @ApiOperation({ summary: 'Remove a passkey', description: 'Needs a step-up token (X-Step-Up). The passkey stops working at once; delete it on the device too.' })
  @ApiNoContentResponse({ description: 'Removed' })
  @ApiNotFound('Passkey')
  @ApiConflict('The passkey is the only way to sign in')
  async remove(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidSchema }) id: string) {
    await this.passkeys.remove(user.id, id);
  }

  /** Adding a passkey needs at least one of the two switches: a passkey that nothing can use is of no help. */
  private async assertPasskeysAllowed(): Promise<void> {
    const signIn = await this.settings.featureState('auth.passkey');
    if (signIn.enabled) return;
    const second = await this.settings.featureState('mfa.passkey');
    if (!second.enabled) throw new FeatureDisabledException('auth.passkey', signIn);
  }

  // ---- sign in with a passkey -----------------------------------------------------------------------------------

  @Post('passkey/options')
  @Public()
  @HttpCode(200)
  @Feature('auth.passkey')
  @StrictThrottle()
  @ApiOperation({
    summary: 'Start signing in with a passkey',
    description: 'No email or password. Returns the options for `startAuthentication()` (also for the autofill form) and a ticket that the web server keeps and sends back with the answer. Valid for 2 minutes, once.',
  })
  @ApiOkResponse({ standardSchema: passkeyLoginOptionsResultSchema })
  loginOptions() {
    return this.login.options();
  }

  @Post('passkey/login')
  @Public()
  @HttpCode(200)
  @Feature('auth.passkey')
  @StrictThrottle()
  @ApiOperation({
    summary: 'Sign in with a passkey',
    description:
      'Returns the token pair. A passkey that the device verified (fingerprint, face or PIN) also counts as the second factor. One that was not verified goes on like a password: 401 `mfa_required` when a second factor is due. Errors: `passkey_expired`, `passkey_unknown`, `passkey_invalid`, `passkey_cloned`.',
  })
  @ApiOkResponse({ standardSchema: tokenPairSchema })
  passkeyLogin(@Body({ schema: passkeyLoginSchema }) body: z.infer<typeof passkeyLoginSchema>, @Headers('x-device-id') deviceId: string | undefined) {
    return this.login.login(body.ticket, asAuthentication(body.response), deviceInfo(deviceId), body.rememberDevice);
  }

  // ---- a passkey as a second factor -----------------------------------------------------------------------------

  @Post('mfa/passkey/options')
  @Public()
  @HttpCode(200)
  @Feature('mfa.passkey')
  @StrictThrottle()
  @ApiOperation({ summary: 'Start a sign-in check with a passkey', description: 'Needs the mfaToken of a sign-in that offered `passkey`. Only your own passkeys are accepted, and the device must verify it was you.' })
  @ApiOkResponse({ standardSchema: mfaPasskeyOptionsResultSchema })
  async mfaOptions(@Body({ schema: mfaPasskeyOptionsSchema }) body: z.infer<typeof mfaPasskeyOptionsSchema>) {
    return { options: await this.challenges.passkeyOptions(body.mfaToken, 'login') };
  }

  @Post('mfa/passkey/verify')
  @Public()
  @HttpCode(200)
  @Feature('mfa.passkey')
  @StrictThrottle()
  @ApiOperation({ summary: 'Finish a sign-in with a passkey as the second factor', description: 'Returns the token pair. Five wrong tries end the mfaToken; wrong tries also count toward the account lockout.' })
  @ApiOkResponse({ standardSchema: tokenPairSchema })
  async mfaVerify(@Body({ schema: mfaPasskeyVerifySchema }) body: z.infer<typeof mfaPasskeyVerifySchema>, @Headers('x-device-id') deviceId: string | undefined) {
    const { session, user } = await this.challenges.verifyPasskey(body.mfaToken, asAuthentication(body.response), 'login');
    return this.pipeline.finishMfaLogin(user.id, session, 'passkey', body.rememberDevice, deviceInfo(deviceId));
  }

  @Post('step-up/passkey/options')
  @HttpCode(200)
  @Feature('mfa.passkey')
  @StrictThrottle()
  @Authenticated()
  @ApiOperation({ summary: 'Start a step-up check with a passkey' })
  @ApiOkResponse({ standardSchema: mfaPasskeyOptionsResultSchema })
  async stepUpOptions(@CurrentUser() user: AuthUser, @Body({ schema: mfaPasskeyOptionsSchema }) body: z.infer<typeof mfaPasskeyOptionsSchema>) {
    return { options: await this.challenges.passkeyOptions(body.mfaToken, 'step_up', user.id) };
  }

  @Post('step-up/passkey/verify')
  @HttpCode(200)
  @Feature('mfa.passkey')
  @StrictThrottle()
  @Authenticated()
  @ApiOperation({ summary: 'Complete a step-up check with a passkey', description: 'Returns a 5-minute stepUpToken like `POST /auth/step-up/verify`.' })
  @ApiOkResponse({ standardSchema: stepUpVerifyResultSchema })
  stepUpVerify(@CurrentUser() user: AuthUser, @Body({ schema: stepUpPasskeyVerifySchema }) body: z.infer<typeof stepUpPasskeyVerifySchema>) {
    return this.stepUp.verifyPasskey(user, body.mfaToken, asAuthentication(body.response));
  }
}
