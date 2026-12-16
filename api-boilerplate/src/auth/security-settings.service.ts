import { BadRequestException, ForbiddenException, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { DataSource } from 'typeorm';
import { AuditService } from '../audit/audit.service.js';
import { isUniqueViolation } from '../database/errors.js';
import { effectivePreferences } from '../notifications/delivery-preferences.js';
import { SettingsService } from '../settings/settings.service.js';
import { MFA_CONTEXTS, type MfaContext, type MfaMethodType } from '../settings/settings.schemas.js';
import type { AuthUser } from './auth-user.js';
import { UserSecuritySettingsEntity, type NotificationPreferences } from './entities/user-security.entities.js';
import { InAppAuthenticatorService } from './inapp-authenticator.service.js';
import { MfaMethodsService } from './mfa-methods.service.js';

export interface SecuritySettingsPatch {
  preferences?: Partial<Record<MfaContext, MfaMethodType[]>> | undefined;
  newDeviceAlerts?: boolean | undefined;
  notificationPreferences?: NotificationPreferences | undefined;
}

@Injectable()
export class SecuritySettingsService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly methods: MfaMethodsService,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
    private readonly inapp: InAppAuthenticatorService,
  ) {}

  private get repository() {
    return this.dataSource.getRepository(UserSecuritySettingsEntity);
  }

  async ensure(userId: string): Promise<UserSecuritySettingsEntity> {
    const existing = await this.repository.findOneBy({ userId });
    if (existing) return existing;
    try {
      await this.repository.insert({ userId, mfaPreferences: null, notificationPreferences: null, pendingPhone: null, newDeviceAlerts: true });
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
    }
    return this.repository.findOneByOrFail({ userId });
  }

  async get(user: AuthUser) {
    const policy = await this.settings.mfaPolicy();
    const org = await this.settings.notifications();
    const { enrolled, available, preferences } = await this.methods.enrolled(user.id);
    const saved = await this.repository.findOneBy({ userId: user.id });
    const effective: Record<string, MfaMethodType[]> = {};
    const ownOrder: Record<string, boolean> = {};
    const allowed: Record<string, MfaMethodType[]> = {};
    for (const context of MFA_CONTEXTS) {
      const resolved = await this.methods.resolve(user.id, context, { approve: 'listing' });
      effective[context] = resolved.methods.map((m) => m.type);
      allowed[context] = policy.contexts[context].allowedMethods;
      ownOrder[context] = (preferences[context]?.length ?? 0) > 0;
    }
    return {
      preferences: effective,
      ownOrder,
      newDeviceAlerts: saved?.newDeviceAlerts ?? true,
      inappAuthenticator: { enabled: saved?.inappAuthenticator === true, available: await this.inapp.isAllowed() },
      notificationPreferences: effectivePreferences(saved?.notificationPreferences, org),
      enrolled,
      available,
      allowed,
      rememberDeviceDays: policy.rememberDeviceDays,
      organization: { allowUserOptOut: org.allowUserOptOut, newDeviceAlerts: org.newDeviceAlerts, inApp: org.inApp, email: org.email, sms: org.sms },
    };
  }

  async update(user: AuthUser, patch: SecuritySettingsPatch) {
    const policy = await this.settings.mfaPolicy();
    const org = await this.settings.notifications();
    const { available, preferences: current } = await this.methods.enrolled(user.id);
    const changes: Partial<UserSecuritySettingsEntity> = {};
    const changed: string[] = [];

    if (patch.preferences) {
      const next: Partial<Record<MfaContext, MfaMethodType[]>> = {};
      for (const context of MFA_CONTEXTS) {
        if (current[context]) next[context] = current[context];
        const list = patch.preferences[context];
        if (!list) continue;
        const refused = list.filter((m) => !policy.contexts[context].allowedMethods.includes(m) || !available[m]);
        if (refused.length > 0) throw new BadRequestException(`Not available for ${context}: ${refused.join(', ')}`);
        if (new Set(list).size !== list.length) throw new BadRequestException('A method can only appear once per list');
        if (list.length === 0) delete next[context];
        else next[context] = list;
      }
      changes.mfaPreferences = Object.keys(next).length > 0 ? next : null;
      changed.push('preferences');
    }
    if (patch.newDeviceAlerts !== undefined) {
      if (!patch.newDeviceAlerts && !org.allowUserOptOut) throw new ForbiddenException('Your organization does not allow turning new-device alerts off');
      changes.newDeviceAlerts = patch.newDeviceAlerts;
      changed.push('newDeviceAlerts');
    }
    if (patch.notificationPreferences) {
      if (!org.allowUserOptOut) throw new ForbiddenException('Your organization does not allow changing notification preferences');
      const saved = (await this.repository.findOneBy({ userId: user.id }))?.notificationPreferences ?? {};
      const merged: NotificationPreferences = { ...saved };
      for (const [category, choice] of Object.entries(patch.notificationPreferences) as [keyof NotificationPreferences, Record<string, boolean>][]) {
        merged[category] = { ...(saved[category] ?? {}), ...choice };
      }
      changes.notificationPreferences = merged;
      changed.push('notificationPreferences');
    }
    if (changed.length > 0) {
      await this.ensure(user.id);
      await this.repository.update({ userId: user.id }, changes as never);
      const addedEmail =
        !!changes.mfaPreferences && MFA_CONTEXTS.some((c) => changes.mfaPreferences?.[c]?.includes('email')) && !MFA_CONTEXTS.some((c) => current[c]?.includes('email'));
      await this.audit.record({ action: 'auth:security-settings', outcome: 'success', actorId: user.id, resourceType: 'users', resourceId: user.id, details: { changed } });
      if (addedEmail) {
        await this.audit.record({ action: 'auth:mfa-method-add', outcome: 'success', actorId: user.id, resourceType: 'users', resourceId: user.id, details: { method: 'email' } });
      }
    }
    return this.get(user);
  }
}
