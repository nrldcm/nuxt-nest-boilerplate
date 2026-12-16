import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.js';
import { ApprovalsController } from './approvals.controller.js';
import { ApprovalsService } from './approvals.service.js';
import { ContactVerificationService } from './contact-verification.service.js';
import { DevicesService } from './devices.service.js';
import { IdentityController } from './identity.controller.js';
import { InAppAuthenticatorService } from './inapp-authenticator.service.js';
import { LockoutService } from './lockout.service.js';
import { LoginPipeline, MfaSessionLookup } from './login-pipeline.service.js';
import { MfaChallengeService } from './mfa-challenge.service.js';
import { MfaMethodsService } from './mfa-methods.service.js';
import { OtpService } from './otp.service.js';
import { SecuritySettingsService } from './security-settings.service.js';
import { SessionIssuer } from './session-issuer.js';
import { GeoLocator, createGeoLocator } from './sessions/geo-locator.js';
import { SessionsController } from './sessions/sessions.controller.js';
import { SessionsService } from './sessions/sessions.service.js';
import { PasskeyLoginService } from './passkeys/passkey-login.service.js';
import { PasskeysController } from './passkeys/passkeys.controller.js';
import { PasskeysService } from './passkeys/passkeys.service.js';
import { StepUpGuard, StepUpService } from './step-up.js';

@Global()
@Module({
  controllers: [IdentityController, ApprovalsController, SessionsController, PasskeysController],
  providers: [
    {
      provide: GeoLocator,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) =>
        createGeoLocator(config.get('GEOIP_PROVIDER', { infer: true }), config.get('IPINFO_TOKEN', { infer: true })),
    },
    SessionsService,
    ApprovalsService,
    InAppAuthenticatorService,
    PasskeysService,
    PasskeyLoginService,
    SessionIssuer,
    LockoutService,
    OtpService,
    MfaMethodsService,
    MfaChallengeService,
    DevicesService,
    LoginPipeline,
    MfaSessionLookup,
    StepUpService,
    StepUpGuard,
    SecuritySettingsService,
    ContactVerificationService,
  ],
  exports: [InAppAuthenticatorService, PasskeysService, SessionsService, SessionIssuer, LoginPipeline, MfaSessionLookup, StepUpService, StepUpGuard, ContactVerificationService, LockoutService, MfaMethodsService, SecuritySettingsService],
})
export class IdentityModule {}
