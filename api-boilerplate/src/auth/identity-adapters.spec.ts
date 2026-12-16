import type { MfaService } from '@nestjs/authentication';
import type { DataSource } from 'typeorm';
import { UserEntity } from '../users/entities/user.entity.js';
import { UserSecuritySettingsEntity } from './entities/user-security.entities.js';
import { MfaResetAdapter } from './identity-adapters.js';
import { PasskeyEntity } from './passkeys/passkey.entities.js';

describe('MfaResetAdapter', () => {
  it('account recovery removes every method and switches the in-app authenticator off', async () => {
    const security = { update: vi.fn(async () => undefined) };
    const users = { update: vi.fn(async () => undefined) };
    const passkeys = { delete: vi.fn(async () => undefined) };
    const repositories = new Map<unknown, unknown>([[UserSecuritySettingsEntity, security], [UserEntity, users], [PasskeyEntity, passkeys]]);
    const manager = { getRepository: (entity: unknown) => repositories.get(entity) };
    const mfa = { disable: vi.fn(async () => undefined) };
    const adapter = new MfaResetAdapter({} as DataSource, mfa as unknown as MfaService);

    await adapter.resetAll('u1', manager as never);

    expect(mfa.disable).toHaveBeenCalledWith('u1');
    expect(security.update).toHaveBeenCalledWith({ userId: 'u1' }, { mfaPreferences: null, inappAuthenticator: false });
    expect(users.update).toHaveBeenCalledWith({ id: 'u1' }, { phoneVerifiedAt: null });
    expect(passkeys.delete).toHaveBeenCalledWith({ userId: 'u1' });
  });
});
