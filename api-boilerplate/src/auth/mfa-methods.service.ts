import { Injectable } from '@nestjs/common';
import { MfaService } from '@nestjs/authentication';
import { InjectDataSource } from '@nestjs/typeorm';
import { MoreThan, type DataSource } from 'typeorm';
import { maskEmail, maskPhone } from '../notifications/phone.js';
import { SettingsService } from '../settings/settings.service.js';
import { MFA_CONTEXTS, MFA_METHOD_TYPES, type ContextPolicy, type MfaContext, type MfaMethodType } from '../settings/settings.schemas.js';
import { UserEntity } from '../users/entities/user.entity.js';
import { ApprovalsService, type ApprovalRequester } from './approvals.service.js';
import { PasswordResetTokenEntity } from './entities/account-tokens.entities.js';
import { UserSecuritySettingsEntity } from './entities/user-security.entities.js';
import { InAppAuthenticatorService, type InAppAsker } from './inapp-authenticator.service.js';
import { PasskeysService } from './passkeys/passkeys.service.js';

/**
 * After a password reset by email, email is not offered as the second check for this long to someone who has a stronger
 * method. Otherwise whoever gets into a mailbox could reset the password and pass the check with that mailbox alone.
 */
export const EMAIL_PAUSE_AFTER_RESET_MS = 7 * 24 * 3_600_000;

export interface MethodDescriptor {
  type: MfaMethodType;
  target?: string;
  /** On `totp`: the code shown inside the app works as well. */
  inApp?: true;
}

/**
 * What a person is offered. The authenticator app and the in-app authenticator are one thing to them (the in-app code only
 * saves opening the phone), so they are one entry, where the first of the two was. Either code works in it.
 */
export function offeredMethods(methods: readonly MethodDescriptor[]): MethodDescriptor[] {
  const isAuthenticator = (m: MethodDescriptor) => m.type === 'totp' || m.type === 'inapp';
  if (methods.filter(isAuthenticator).length < 2) return [...methods];
  const first = methods.findIndex(isAuthenticator);
  return methods.flatMap((m, index) => (index === first ? [{ type: 'totp' as const, inApp: true as const }] : isAuthenticator(m) ? [] : [m]));
}

/** Methods that never count as set up on their own: they depend on the person's other sessions. */
const IMPLICIT: ReadonlySet<MfaMethodType> = new Set<MfaMethodType>(['approve', 'inapp']);

export type Enrolled = Record<MfaMethodType, boolean>;

/**
 * Whether `approve` ("Approve on another device") may be listed. It needs no enrollment, but it is only usable while
 * another open session could answer: pass the device that is signing in (or the session that wants a step-up) to
 * check that, or `'listing'` to show it in the user's method order without checking.
 */
export type ApproveOption = 'listing' | ApprovalRequester;

export interface ResolveOptions {
  approve?: ApproveOption | null;
}

export interface ResolvedMethods {
  policy: ContextPolicy;
  enrolled: Enrolled;
  /** Methods the user can use now, in fallback order: the first one is the default. */
  methods: MethodDescriptor[];
  /** A method was dropped only because its feature switch is off. */
  droppedByFeature: boolean;
  /** The user has an explicit factor (authenticator or verified phone), or opted into email. */
  hasEnrolledMethod: boolean;
}

type Preferences = Partial<Record<MfaContext, MfaMethodType[]>>;

/**
 * Works out which verification methods a user can use in a context: what the organization allows,
 * what the user enrolled, what feature switches leave on, ordered by the user's preferences
 * and then by the organization's order. Someone who saved no order of their own follows the organization's order as it is:
 * a verified email is part of it as soon as they are asked to verify at all. Email alone never makes sign-in ask for a code;
 * only picking it does (`enrolled.email`). Someone who saved an order without email is never offered email.
 */
@Injectable()
export class MfaMethodsService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly mfa: MfaService,
    private readonly settings: SettingsService,
    private readonly approvals: ApprovalsService,
    private readonly passkeys: PasskeysService,
    private readonly inapp: InAppAuthenticatorService,
  ) {}

  async enrolled(userId: string): Promise<{ enrolled: Enrolled; available: Enrolled; user: UserEntity | null; preferences: Preferences }> {
    const user = await this.dataSource.getRepository(UserEntity).findOneBy({ id: userId });
    const saved = await this.dataSource.getRepository(UserSecuritySettingsEntity).findOneBy({ userId });
    const preferences = saved?.mfaPreferences ?? {};
    const totp = await this.mfa.isEnrolled(userId);
    const backup = totp && (await this.mfa.remainingRecoveryCodes(userId)) > 0;
    const phone = !!user?.phone && !!user.phoneVerifiedAt;
    const passkey = (await this.passkeys.count(userId)) > 0;
    // Like `approve`, the in-app authenticator is never a way to be asked for a check: it only follows the person's switch.
    const inapp = saved?.inappAuthenticator === true;
    const emailVerified = !!user?.emailVerifiedAt;
    const optedIntoEmail = MFA_CONTEXTS.some((c) => preferences[c]?.includes('email'));
    return {
      user,
      preferences,
      // `approve` needs no setup: whether it can be used depends on the other sessions, checked when it is offered.
      enrolled: { sms: phone, email: emailVerified && optedIntoEmail, totp, backup, approve: true, passkey, inapp },
      available: { sms: phone, email: emailVerified, totp, backup, approve: true, passkey, inapp },
    };
  }

  private passwordWasReset(userId: string): Promise<boolean> {
    return this.dataSource.getRepository(PasswordResetTokenEntity).existsBy({ userId, usedAt: MoreThan(new Date(Date.now() - EMAIL_PAUSE_AFTER_RESET_MS)) });
  }

  /** A step-up names the asking session; a sign-in only has its device. */
  private asker(requester: ApprovalRequester): InAppAsker {
    return { kind: requester.sessionId ? 'step_up' : 'login', sessionId: requester.sessionId ?? null, deviceIdHash: requester.deviceIdHash };
  }

  async resolve(userId: string, context: MfaContext, options: ResolveOptions = {}): Promise<ResolvedMethods> {
    const policy = (await this.settings.mfaPolicy()).contexts[context];
    const { user, preferences, enrolled, available } = await this.enrolled(userId);
    const own = preferences[context]?.length ? preferences[context] : null;
    const setUp = MFA_METHOD_TYPES.some((type) => !IMPLICIT.has(type) && enrolled[type]);
    const stronger = (['sms', 'totp', 'passkey'] as const).some((type) => enrolled[type] && policy.allowedMethods.includes(type));
    const paused = stronger && options.approve !== 'listing' && (await this.passwordWasReset(userId));
    const email = available.email && !paused && (own ? own.includes('email') : setUp || policy.required);
    const usable = (type: MfaMethodType) => policy.allowedMethods.includes(type) && (type === 'email' ? email : enrolled[type]);
    const preferred = (own ?? []).filter(usable);
    const ordered = [...new Set([...preferred, ...policy.allowedMethods.filter(usable)])];
    // A required check must not lock out people whose own order has nothing left that works.
    if (!ordered.some((type) => !IMPLICIT.has(type)) && policy.required && available.email && policy.allowedMethods.includes('email')) ordered.unshift('email');

    const methods: MethodDescriptor[] = [];
    let droppedByFeature = false;
    for (const type of ordered) {
      if (!(await this.settings.featureState(`mfa.${type}`)).enabled) {
        droppedByFeature = true;
        continue;
      }
      if (type === 'approve') {
        if (!options.approve) continue;
        if (options.approve !== 'listing' && !(await this.approvals.isAvailable(userId, options.approve))) continue;
        methods.push({ type });
        continue;
      }
      if (type === 'inapp') {
        if (!options.approve) continue;
        if (options.approve !== 'listing' && !(await this.inapp.isAvailable(userId, this.asker(options.approve)))) continue;
        methods.push({ type });
        continue;
      }
      if (type === 'sms') methods.push({ type, target: maskPhone(user!.phone!) });
      else if (type === 'email') methods.push({ type, target: maskEmail(user!.email) });
      else methods.push({ type });
    }
    return { policy, enrolled, methods, droppedByFeature, hasEnrolledMethod: MFA_METHOD_TYPES.some((t) => !IMPLICIT.has(t) && enrolled[t]) };
  }
}
