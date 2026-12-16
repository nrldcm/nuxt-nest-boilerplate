import type { EntityManager } from 'typeorm';
import type { UserEntity } from '../users/entities/user.entity.js';
import type { AuthUser } from './auth-user.js';

export interface DeviceInfo {
  deviceId: string | null;
  ip: string | null;
  userAgent: string | null;
}

export type FirstFactor = 'password' | 'google' | 'facebook' | 'passkey';

/** What a first factor can add to the sign-in. */
export interface FirstFactorOptions {
  /**
   * The first factor already proved who the person is and that they were there (a passkey with user verification): no
   * second check is asked for. The session counts as one that passed a second factor, and may approve other devices.
   */
  satisfiesMfa?: boolean;
  /** Skip the login check on this device next time (only with `satisfiesMfa`, like after a code). */
  rememberDevice?: boolean;
}

/** Ends a first-factor login in the shared pipeline (MFA, device checks, new-device alert, token issue). */
export abstract class FirstFactorPort {
  abstract complete(user: UserEntity, device: DeviceInfo, firstFactor: FirstFactor, options?: FirstFactorOptions): Promise<unknown>;
}

export interface NotificationInput {
  channel: 'email' | 'sms';
  to: string;
  template: string;
  data: Record<string, unknown>;
  userId?: string;
}

export abstract class NotifierPort {
  abstract send(input: NotificationInput): Promise<unknown>;
}

/** Creates and emails an email-verification token. */
export abstract class EmailVerificationPort {
  abstract send(user: { id: string; email: string; firstName: string }): Promise<void>;
}

export abstract class FeaturePort {
  abstract assertEnabled(key: string): Promise<void>;
  abstract isEnabled(key: string): Promise<boolean>;
}

export interface SignupSettings {
  enabled: boolean;
  requireApproval: boolean;
  requireEmailVerification: boolean;
}

export abstract class SettingsPort {
  abstract signup(): Promise<SignupSettings>;
  abstract onboardingSmsEnabled(): Promise<boolean>;
}

/** Asserts that the request carries a valid step-up token for the context (for routes where step-up is conditional). */
export abstract class StepUpPort {
  abstract assert(actor: AuthUser, stepUpToken: string | undefined, context: 'sensitive'): Promise<void>;
}

/** Resolves an `mfaToken` of a half-finished login to its user, without consuming it. */
export abstract class MfaSessionPort {
  abstract resolveUserId(mfaToken: string): Promise<string | null>;
}

/** Removes every MFA method of a user (totp, backup codes, sms and email preferences). */
export abstract class MfaResetPort {
  /** Pass the caller's transaction manager when it already holds a lock on the user row. */
  abstract resetAll(userId: string, manager?: EntityManager): Promise<void>;
}
