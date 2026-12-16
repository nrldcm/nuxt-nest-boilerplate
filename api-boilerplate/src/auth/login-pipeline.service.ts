import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { DataSource } from 'typeorm';
import { AuditService } from '../audit/audit.service.js';
import { ApiException } from '../common/http/api-exception.js';
import { webUrl } from '../common/web-url.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { FeatureDisabledException } from '../settings/feature.js';
import { MaintenanceService } from '../settings/maintenance.service.js';
import { SettingsService } from '../settings/settings.service.js';
import type { MfaMethodType } from '../settings/settings.schemas.js';
import { UserEntity } from '../users/entities/user.entity.js';
import { AuthUserLoader } from './auth-user.loader.js';
import { DevicesService } from './devices.service.js';
import { UserSecuritySettingsEntity } from './entities/user-security.entities.js';
import { FirstFactorPort, MfaSessionPort, type DeviceInfo, type FirstFactor, type FirstFactorOptions } from './identity-ports.js';
import { MfaChallengeService, mfaRequired } from './mfa-challenge.service.js';
import { MfaMethodsService, offeredMethods } from './mfa-methods.service.js';
import { SessionIssuer } from './session-issuer.js';
import { parseUserAgent } from '../common/user-agent.js';

/**
 * What happens after any first factor (password, Google, Facebook): maintenance gate, MFA
 * challenge, device recording, new-device alert, token issue. Social login reuses it through
 * FirstFactorPort, so it can never skip MFA or the alert.
 */
@Injectable()
export class LoginPipeline extends FirstFactorPort {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly methods: MfaMethodsService,
    private readonly challenges: MfaChallengeService,
    private readonly devices: DevicesService,
    private readonly issuer: SessionIssuer,
    private readonly settings: SettingsService,
    private readonly maintenance: MaintenanceService,
    private readonly loader: AuthUserLoader,
    private readonly notifications: NotificationsService,
    private readonly audit: AuditService,
  ) {
    super();
  }

  /** Throws 401 `mfa_required` {mfaToken, methods} when a second factor is needed; otherwise returns the token pair. */
  async complete(user: UserEntity, device: DeviceInfo, firstFactor: FirstFactor, options: FirstFactorOptions = {}) {
    const loaded = await this.loader.load(user.id);
    await this.maintenance.assertUserAllowed(loaded?.user.roles.map((r) => r.name) ?? []);

    await this.assertDeviceAllowed(user.id, device);

    const deviceIdHash = this.devices.hashDeviceId(device.deviceId);
    const resolved = await this.methods.resolve(user.id, 'login', { approve: { deviceIdHash, userAgent: device.userAgent, ip: device.ip } });
    // A first factor that already proved the person was there (a passkey with user verification) is the second check too.
    const needsChallenge = !options.satisfiesMfa && (resolved.policy.required || resolved.hasEnrolledMethod);
    let trusted = false;
    if (needsChallenge) {
      const rememberDays = (await this.settings.mfaPolicy()).rememberDeviceDays;
      trusted = rememberDays > 0 && (await this.devices.isTrusted(user.id, device.deviceId));
      if (!trusted && resolved.methods.length === 0) {
        if (resolved.droppedByFeature) throw new FeatureDisabledException('mfa', { message: 'Verification is temporarily unavailable. Try again later.' });
        // Also when it is not required: someone who set up a method is never signed in with the password alone.
        throw new ApiException(403, 'mfa_method_unavailable', 'None of your verification methods is allowed for signing in. Ask an administrator for help.', { extra: { context: 'login' } });
      }
      if (!trusted && resolved.methods.length > 0) {
        const mfaToken = await this.challenges.createSession({
          userId: user.id,
          kind: 'login',
          context: 'login',
          device: { ip: device.ip, userAgent: device.userAgent, deviceIdHash },
          firstFactor,
        });
        throw mfaRequired(mfaToken, offeredMethods(resolved.methods), device.deviceId ? rememberDays : 0);
      }
    }
    if (options.satisfiesMfa) return this.issue(user, device, firstFactor, 'passkey', options.rememberDevice ?? false);
    return this.issue(user, device, firstFactor, undefined, false, trusted);
  }

  /** Called after the MFA code was verified: finishes the half-done login. */
  async finishMfaLogin(userId: string, session: { firstFactor: string; ip: string | null; userAgent: string | null; deviceIdHash: string | null }, method: MfaMethodType, rememberDevice: boolean, device: DeviceInfo) {
    const user = await this.dataSource.getRepository(UserEntity).findOneByOrFail({ id: userId });
    const loaded = await this.loader.load(userId);
    await this.maintenance.assertUserAllowed(loaded?.user.roles.map((r) => r.name) ?? []);
    await this.assertDeviceAllowed(userId, device);
    return this.issue(user, { ...device, ip: session.ip ?? device.ip, userAgent: session.userAgent ?? device.userAgent }, session.firstFactor, method, rememberDevice);
  }

  private async assertDeviceAllowed(userId: string, device: DeviceInfo): Promise<void> {
    if (!(await this.devices.isBlocked(userId, device.deviceId))) return;
    await this.audit.record({
      action: 'auth:login',
      outcome: 'denied',
      actorId: userId,
      resourceType: 'users',
      resourceId: userId,
      details: { reason: 'device-blocked', device: parseUserAgent(device.userAgent).label },
    });
    throw new ApiException(403, 'device_blocked', 'This device was blocked by the account owner. Sign in from another device to unblock it');
  }

  private async issue(user: UserEntity, device: DeviceInfo, firstFactor: string, mfaMethod: MfaMethodType | undefined, rememberDevice: boolean, trustedDevice = false) {
    const policy = await this.settings.mfaPolicy();
    const trustDays = rememberDevice && mfaMethod ? policy.rememberDeviceDays : 0;
    const recorded = await this.devices.recordLogin(user.id, device, { trustDays });
    const tokens = await this.issuer.issue({ userId: user.id, firstFactor, mfaMethod, deviceIdHash: recorded.deviceIdHash, ip: device.ip, userAgent: device.userAgent });

    await this.dataSource.getRepository(UserEntity).update({ id: user.id }, { failedLoginCount: 0, lockedUntil: null, lastLoginAt: new Date() });
    await this.audit.record({
      action: 'auth:login',
      outcome: 'success',
      actorId: user.id,
      resourceType: 'users',
      resourceId: user.id,
      details: { mfa: mfaMethod ?? false, firstFactor, newDevice: recorded.isNew, ...(trustedDevice ? { trustedDevice } : {}), ...(trustDays > 0 ? { trustedForDays: trustDays } : {}) },
    });
    if (recorded.isNew) await this.alertNewDevice(user, device, recorded.label);
    return tokens;
  }

  private async alertNewDevice(user: UserEntity, device: DeviceInfo, label: string): Promise<void> {
    await this.audit.record({
      action: 'auth:new-device',
      outcome: 'success',
      actorId: user.id,
      resourceType: 'users',
      resourceId: user.id,
      details: { device: label },
    });
    const org = await this.settings.notifications();
    const saved = await this.dataSource.getRepository(UserSecuritySettingsEntity).findOneBy({ userId: user.id });
    if (!org.newDeviceAlerts || saved?.newDeviceAlerts === false) return;
    await this.notifications.send({
      channel: 'email',
      to: user.email,
      userId: user.id,
      template: 'new-device-login',
      data: {
        firstName: user.firstName,
        device: parseUserAgent(device.userAgent).label || label,
        ip: device.ip ?? 'unknown',
        time: new Date().toISOString(),
        notMeLink: webUrl('/forgot-password'),
      },
    });
  }
}

/** Resolves the user of a half-finished login (for the recovery request that part B opens). */
@Injectable()
export class MfaSessionLookup extends MfaSessionPort {
  constructor(private readonly challenges: MfaChallengeService) {
    super();
  }

  async resolveUserId(mfaToken: string): Promise<string | null> {
    return (await this.challenges.findSession(mfaToken, 'login'))?.userId ?? null;
  }
}
