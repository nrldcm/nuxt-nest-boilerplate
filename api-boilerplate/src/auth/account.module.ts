import { Module } from '@nestjs/common';
import { UserApprovalController } from '../users/user-approval.controller.js';
import { UserApprovalService } from '../users/user-approval.service.js';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { SettingsModule } from '../settings/settings.module.js';
import { AccountController } from './account.controller.js';
import { MfaResetAdapter, SettingsFeatureAdapter, SettingsSignupAdapter } from './identity-adapters.js';
import { ContactVerificationService } from './contact-verification.service.js';
import { LoginPipeline, MfaSessionLookup } from './login-pipeline.service.js';
import { StepUpService } from './step-up.js';
import { EmailVerificationPort, FeaturePort, FirstFactorPort, MfaResetPort, MfaSessionPort, NotifierPort, SettingsPort, StepUpPort } from './identity-ports.js';
import { OAuthController } from './oauth/oauth.controller.js';
import { OAuthService } from './oauth/oauth.service.js';
import { PasswordResetService } from './password-reset.service.js';
import { RecoveryService } from './recovery.service.js';
import { SignupService } from './signup.service.js';

/**
 * Sign-up, approval, password reset, recovery and social login. Imported before UsersModule so
 * `GET /users/recovery-requests` is matched before `GET /users/:id`.
 */
@Module({
  imports: [NotificationsModule, SettingsModule],
  controllers: [UserApprovalController, AccountController, OAuthController],
  providers: [
    SignupService,
    PasswordResetService,
    RecoveryService,
    OAuthService,
    UserApprovalService,
    { provide: NotifierPort, useExisting: NotificationsService },
    { provide: FeaturePort, useClass: SettingsFeatureAdapter },
    { provide: SettingsPort, useClass: SettingsSignupAdapter },
    { provide: MfaResetPort, useClass: MfaResetAdapter },
    { provide: FirstFactorPort, useExisting: LoginPipeline },
    { provide: StepUpPort, useExisting: StepUpService },
    { provide: EmailVerificationPort, useExisting: ContactVerificationService },
    { provide: MfaSessionPort, useExisting: MfaSessionLookup },
  ],
  exports: [SignupService],
})
export class AccountModule {}
