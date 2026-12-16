import { Injectable } from '@nestjs/common';
import { MfaService } from '@nestjs/authentication';
import { InjectDataSource } from '@nestjs/typeorm';
import type { DataSource, EntityManager } from 'typeorm';
import { UserEntity } from '../users/entities/user.entity.js';
import { UserSecuritySettingsEntity } from './entities/user-security.entities.js';
import { PasskeyEntity } from './passkeys/passkey.entities.js';
import { FeatureDisabledException } from '../settings/feature.js';
import { SettingsService } from '../settings/settings.service.js';
import { FeaturePort, MfaResetPort, SettingsPort, type SignupSettings } from './identity-ports.js';

@Injectable()
export class SettingsFeatureAdapter extends FeaturePort {
  constructor(private readonly settings: SettingsService) {
    super();
  }

  async isEnabled(key: string): Promise<boolean> {
    return (await this.settings.featureState(key)).enabled;
  }

  async assertEnabled(key: string): Promise<void> {
    const state = await this.settings.featureState(key);
    if (!state.enabled) throw new FeatureDisabledException(key, state);
  }
}

@Injectable()
export class SettingsSignupAdapter extends SettingsPort {
  constructor(private readonly settings: SettingsService) {
    super();
  }

  signup(): Promise<SignupSettings> {
    return this.settings.signup();
  }

  async onboardingSmsEnabled(): Promise<boolean> {
    return (await this.settings.notifications()).onboardingSms;
  }
}

/** Removes the TOTP secret and backup codes, the saved method order, the in-app authenticator switch, the verified phone (the SMS method) and every passkey. */
@Injectable()
export class MfaResetAdapter extends MfaResetPort {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly mfa: MfaService,
  ) {
    super();
  }

  async resetAll(userId: string, manager?: EntityManager): Promise<void> {
    const db = manager ?? this.dataSource;
    await this.mfa.disable(userId);
    await db.getRepository(UserSecuritySettingsEntity).update({ userId }, { mfaPreferences: null, inappAuthenticator: false });
    await db.getRepository(UserEntity).update({ id: userId }, { phoneVerifiedAt: null });
    await db.getRepository(PasskeyEntity).delete({ userId });
  }
}
