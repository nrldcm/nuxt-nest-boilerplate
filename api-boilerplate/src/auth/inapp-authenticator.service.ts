import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import { IsNull, type DataSource } from 'typeorm';
import { AuditService } from '../audit/audit.service.js';
import { deriveKey, hmacHex, safeEqual } from '../common/crypto/secrets.js';
import { ApiException } from '../common/http/api-exception.js';
import type { Env } from '../config/env.js';
import { isUniqueViolation } from '../database/errors.js';
import { FeatureDisabledException } from '../settings/feature.js';
import { MFA_CONTEXTS } from '../settings/settings.schemas.js';
import { SettingsService } from '../settings/settings.service.js';
import type { AuthUser } from './auth-user.js';
import { ApprovalsService } from './approvals.service.js';
import { UserSecuritySettingsEntity } from './entities/user-security.entities.js';
import { UserSessionEntity } from './entities/user-session.entity.js';

export const INAPP_PERIOD_SECONDS = 30;
/** At most this many sessions are compared with a typed code. */
export const INAPP_MAX_SESSIONS = 20;

/** Who is asking to be confirmed. A step-up names the asking session; a login only knows its device. */
export interface InAppAsker {
  kind: 'login' | 'step_up';
  sessionId?: string | null;
  deviceIdHash: string | null;
}

const notAllowed = () => new ApiException(403, 'app_session_not_allowed', 'Do this in the dashboard: an app cannot do it for you');

/**
 * The in-app authenticator: a session that was itself verified shows a 6-digit code, which confirms a sign-in on
 * ANOTHER device or an action asked by ANOTHER session, never the session that shows it. The code is derived from the
 * user, the displaying session and a 30-second step with a key from OTP_PEPPER; nothing about it is stored except the
 * last step that was used (`user_sessions.inapp_used_step`), so a code works once.
 */
@Injectable()
export class InAppAuthenticatorService {
  private readonly key: string;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly approvals: ApprovalsService,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
    config: ConfigService<Env, true>,
  ) {
    this.key = deriveKey(config.get('OTP_PEPPER', { infer: true }), 'inapp-authenticator').toString('base64');
  }

  private get saved() {
    return this.dataSource.getRepository(UserSecuritySettingsEntity);
  }

  private get userSessions() {
    return this.dataSource.getRepository(UserSessionEntity);
  }

  // ---- the code -----------------------------------------------------------------------------------------------

  stepAt(now: Date): number {
    return Math.floor(now.getTime() / 1000 / INAPP_PERIOD_SECONDS);
  }

  /** The 6-digit code that `sessionId` shows during `step`. */
  codeFor(userId: string, sessionId: string, step: number): string {
    const digest = hmacHex(this.key, 'inapp-code', userId, sessionId, String(step));
    return String(Number.parseInt(digest.slice(0, 8), 16) % 1_000_000).padStart(6, '0');
  }

  // ---- the switch ---------------------------------------------------------------------------------------------

  async isOn(userId: string): Promise<boolean> {
    return (await this.saved.findOneBy({ userId }))?.inappAuthenticator === true;
  }

  /** Whether the organization allows the method in at least one context and the feature switch is on. */
  async isAllowed(): Promise<boolean> {
    if (!(await this.settings.featureState('mfa.inapp')).enabled) return false;
    const policy = await this.settings.mfaPolicy();
    return MFA_CONTEXTS.some((context) => policy.contexts[context].allowedMethods.includes('inapp'));
  }

  /** The step-up for turning it on is checked by the route; this refuses an app session, whichever way. */
  async setEnabled(user: AuthUser, enabled: boolean): Promise<{ enabled: boolean }> {
    if (user.clientId) throw notAllowed();
    if (enabled && !(await this.isAllowed())) {
      const feature = await this.settings.featureState('mfa.inapp');
      if (!feature.enabled) throw new FeatureDisabledException('mfa.inapp', feature);
      throw new ApiException(403, 'mfa_method_unavailable', 'Your organization does not allow the in-app authenticator');
    }
    if ((await this.isOn(user.id)) === enabled) return { enabled };
    if (!(await this.saved.existsBy({ userId: user.id }))) {
      try {
        await this.saved.insert({ userId: user.id, mfaPreferences: null, notificationPreferences: null, pendingPhone: null, newDeviceAlerts: true, inappAuthenticator: enabled });
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
      }
    }
    await this.saved.update({ userId: user.id }, { inappAuthenticator: enabled });
    await this.recordChange(user.id, enabled);
    return { enabled };
  }

  /** Never carries a code. Account recovery calls this through MfaResetAdapter. */
  async recordChange(userId: string, enabled: boolean, extra: Record<string, unknown> = {}): Promise<void> {
    await this.audit.record({ action: enabled ? 'auth:inapp-authenticator-on' : 'auth:inapp-authenticator-off', outcome: 'success', actorId: userId, resourceType: 'users', resourceId: userId, ...(Object.keys(extra).length > 0 ? { details: extra } : {}) });
  }

  // ---- showing it -----------------------------------------------------------------------------------------------

  /** The code the calling session shows now. Only a session that may answer "approve on another device" can. */
  async show(user: AuthUser, now = new Date()): Promise<{ code: string; expiresInSeconds: number; periodSeconds: number }> {
    if (user.clientId) throw notAllowed();
    const feature = await this.settings.featureState('mfa.inapp');
    if (!feature.enabled) throw new FeatureDisabledException('mfa.inapp', feature);
    if (!user.sessionId || !(await this.isOn(user.id)) || !(await this.isAllowed())) {
      throw new ApiException(403, 'inapp_off', 'The in-app authenticator is off');
    }
    const row = await this.userSessions.findOneBy({ id: user.sessionId, userId: user.id, endedAt: IsNull() });
    if (!row || !(await this.approvals.mayAnswer(row, now))) {
      throw new ApiException(403, 'inapp_not_allowed', 'This device cannot show a code. Sign in with a verification code on this device first.');
    }
    const step = this.stepAt(now);
    const expiresInSeconds = Math.max(1, Math.ceil(((step + 1) * INAPP_PERIOD_SECONDS * 1000 - now.getTime()) / 1000));
    return { code: this.codeFor(user.id, row.id, step), expiresInSeconds, periodSeconds: INAPP_PERIOD_SECONDS };
  }

  // ---- using it -------------------------------------------------------------------------------------------------

  /**
   * The sessions whose code may confirm for this asker: the user has the feature on, and the session may answer
   * "approve on another device". Never the asking session; for a sign-in never one on the asking device (a sign-in
   * without a device id has no way to tell, so nothing qualifies).
   */
  async eligibleSessions(userId: string, asker: InAppAsker, now = new Date()): Promise<UserSessionEntity[]> {
    if (!(await this.isOn(userId))) return [];
    if (asker.kind === 'login' && !asker.deviceIdHash) return [];
    const rows = await this.approvals.answeringSessions(userId, now);
    return rows
      .filter((row) => row.id !== asker.sessionId && (asker.kind === 'step_up' || row.deviceIdHash !== asker.deviceIdHash))
      .slice(0, INAPP_MAX_SESSIONS);
  }

  async isAvailable(userId: string, asker: InAppAsker, now = new Date()): Promise<boolean> {
    return (await this.eligibleSessions(userId, asker, now)).length > 0;
  }

  /**
   * Checks a typed code against the eligible sessions, for this and the previous step. Every comparison is in
   * constant time and none stops early. A matching code is spent with a conditional UPDATE, so it works once even
   * with several API instances.
   */
  async verifyCode(userId: string, asker: InAppAsker, code: string, now = new Date()): Promise<boolean> {
    const shaped = /^\d{6}$/.test(code);
    const candidates = await this.eligibleSessions(userId, asker, now);
    const step = this.stepAt(now);
    const probe = shaped ? code : 'x'.repeat(6);
    const hits: { id: string; step: number }[] = [];
    for (const row of candidates) {
      for (const at of [step, step - 1]) {
        if (safeEqual(this.codeFor(userId, row.id, at), probe) && shaped) hits.push({ id: row.id, step: at });
      }
    }
    for (const hit of hits) {
      const result = await this.userSessions
        .createQueryBuilder()
        .update()
        .set({ inappUsedStep: hit.step })
        .where('id = :id AND user_id = :userId AND ended_at IS NULL AND (inapp_used_step IS NULL OR inapp_used_step < :step)', { id: hit.id, userId, step: hit.step })
        .updateEntity(false)
        .execute();
      if (result.affected === 1) return true;
    }
    return false;
  }
}
