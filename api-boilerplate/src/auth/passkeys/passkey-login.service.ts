import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { AuthenticationResponseJSON } from '@simplewebauthn/server';
import type { DataSource } from 'typeorm';
import { AuditService } from '../../audit/audit.service.js';
import { ApiException } from '../../common/http/api-exception.js';
import { UserEntity } from '../../users/entities/user.entity.js';
import type { DeviceInfo } from '../identity-ports.js';
import { LockoutService } from '../lockout.service.js';
import { LoginPipeline } from '../login-pipeline.service.js';
import { PasskeysService, type PasskeyCheck, type PasskeyRefusal } from './passkeys.service.js';

const refused = () => new ApiException(401, 'passkey_invalid', 'We could not verify this passkey. Try again, or choose another way to sign in.');

/**
 * "Sign in with a passkey": a first factor like the password, with nothing typed. It ends in the same LoginPipeline, so
 * blocked devices, maintenance, sessions, new-device alerts and trusted devices all behave the same. A passkey that
 * the device checked (fingerprint, face or PIN) is also the second check; one that was not still meets the usual one.
 */
@Injectable()
export class PasskeyLoginService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly passkeys: PasskeysService,
    private readonly pipeline: LoginPipeline,
    private readonly lockout: LockoutService,
    private readonly audit: AuditService,
  ) {}

  options() {
    return this.passkeys.loginOptions();
  }

  /** Returns the token pair, or throws 401 `mfa_required` when the passkey was not verified by the device and a second factor is due. */
  async login(ticket: string, response: AuthenticationResponseJSON, device: DeviceInfo, rememberDevice: boolean) {
    const check = await this.passkeys.checkLogin(ticket, response);
    if (!check.ok) return this.refuse(check);

    const user = await this.dataSource.getRepository(UserEntity).findOneBy({ id: check.passkey.userId });
    if (!user) return this.refuseWith(check.passkey.userId, 'unknown-user', false);
    if (user.lockedUntil && user.lockedUntil > new Date()) return this.refuseWith(user.id, 'locked', false);
    if (user.status !== 'active') return this.refuseWith(user.id, `status-${user.status}`, false);

    return this.pipeline.complete(user, device, 'passkey', check.userVerified ? { satisfiesMfa: true, rememberDevice } : {});
  }

  private async refuse(check: Extract<PasskeyCheck, { ok: false }>): Promise<never> {
    await this.deny(check.userId, `passkey-${check.reason}`, !(['expired', 'unknown'] as PasskeyRefusal[]).includes(check.reason));
    throw check.error;
  }

  private async refuseWith(userId: string | null, reason: string, lock: boolean): Promise<never> {
    await this.deny(userId, reason, lock);
    throw refused();
  }

  private async deny(userId: string | null, reason: string, lock: boolean): Promise<void> {
    await this.audit.record({
      action: 'auth:login',
      outcome: 'denied',
      actorId: userId,
      resourceType: 'users',
      resourceId: userId,
      details: { reason, firstFactor: 'passkey' },
    });
    if (userId && lock) await this.lockout.recordFailure(userId);
  }
}
