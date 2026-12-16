import { AppSettingEntity } from '../../settings/entities/app-setting.entity.js';
import { NotificationOutboxEntity } from '../../notifications/entities/notification-outbox.entity.js';
import { UserNotificationEntity } from '../../notifications/entities/user-notification.entity.js';
import { UserIdentityEntity, OAuthStateEntity } from '../oauth/entities/oauth.entities.js';
import { AccountRecoveryRequestEntity, EmailVerificationTokenEntity, PasswordResetTokenEntity } from './account-tokens.entities.js';
import { PasskeyChallengeEntity, PasskeyEntity } from '../passkeys/passkey.entities.js';
import { LoginApprovalEntity } from './login-approval.entity.js';
import { UserSessionEntity } from './user-session.entity.js';
import { MfaSessionEntity, OtpChallengeEntity, UserDeviceEntity, UserSecuritySettingsEntity } from './user-security.entities.js';

export const IDENTITY_ENTITIES = [
  UserIdentityEntity,
  OAuthStateEntity,
  OtpChallengeEntity,
  MfaSessionEntity,
  PasswordResetTokenEntity,
  EmailVerificationTokenEntity,
  UserDeviceEntity,
  UserSecuritySettingsEntity,
  AppSettingEntity,
  NotificationOutboxEntity,
  UserNotificationEntity,
  AccountRecoveryRequestEntity,
  UserSessionEntity,
  LoginApprovalEntity,
  PasskeyEntity,
  PasskeyChallengeEntity,
];
