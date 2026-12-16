import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import { LessThan, type DataSource } from 'typeorm';
import { AuditService } from '../../audit/audit.service.js';
import { randomToken, sha256Hex } from '../../common/crypto/secrets.js';
import { ApiException } from '../../common/http/api-exception.js';
import { webauthnSettings, type WebAuthnSettings } from '../../config/webauthn.js';
import type { Env } from '../../config/env.js';
import { newId } from '../../database/columns.js';
import { isUniqueViolation } from '../../database/errors.js';
import type { AuthUser } from '../auth-user.js';
import { UserEntity } from '../../users/entities/user.entity.js';
import { UserIdentityEntity } from '../oauth/entities/oauth.entities.js';
import { PasskeyChallengeEntity, PasskeyEntity, type PasskeyPurpose } from './passkey.entities.js';

/** A passkey as the person sees it. The key itself never leaves the server. */
export interface PasskeyView {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
  deviceType: 'singleDevice' | 'multiDevice';
  backedUp: boolean;
  transports: string[];
}

export const PASSKEY_CHALLENGE_TTL_SECONDS = 120;
export const MAX_PASSKEYS_PER_USER = 20;
const PURGE_INTERVAL_MS = 3_600_000;
const PURGE_AFTER_MS = 3_600_000;
/** ES256, EdDSA and RS256: every authenticator in use supports one of them, and the keys stay small. */
const ALGORITHMS = [-7, -8, -257];
const MAX_CREDENTIAL_ID_LENGTH = 512;

/** Why a passkey was refused. Only the audit trail sees it; the person gets a plain message. */
export type PasskeyRefusal = 'expired' | 'unknown' | 'user-handle' | 'origin' | 'rp-id' | 'challenge' | 'signature' | 'counter-regression' | 'user-verification' | 'invalid';

export type PasskeyCheck =
  | { ok: true; passkey: PasskeyEntity; userVerified: boolean; backedUp: boolean }
  | { ok: false; reason: PasskeyRefusal; error: ApiException; userId: string | null };

const messages: Record<string, [number, string, string]> = {
  expired: [400, 'passkey_expired', 'The passkey request ran out of time. Try again.'],
  unknown: [401, 'passkey_unknown', 'This passkey is not registered for your account. Choose another way to continue.'],
  'counter-regression': [401, 'passkey_cloned', 'This passkey was refused because it looks like a copy. Choose another way to continue.'],
  'user-verification': [401, 'passkey_not_verified', 'Your device did not check that it was you (fingerprint, face or PIN). Try again.'],
};

const refusal = (reason: PasskeyRefusal): ApiException => {
  const [status, code, message] = messages[reason] ?? [401, 'passkey_invalid', 'We could not verify this passkey. Try again, or choose another way to continue.'];
  return new ApiException(status, code, message);
};

function classify(error: unknown): PasskeyRefusal {
  const text = error instanceof Error ? error.message : '';
  if (/counter/i.test(text)) return 'counter-regression';
  if (/origin/i.test(text)) return 'origin';
  if (/rp ?id/i.test(text)) return 'rp-id';
  if (/user verification/i.test(text)) return 'user-verification';
  if (/challenge/i.test(text)) return 'challenge';
  if (/signature/i.test(text)) return 'signature';
  return 'invalid';
}

const transportsOf = (row: Pick<PasskeyEntity, 'transports'>): string[] => (row.transports ? row.transports.split(',').filter(Boolean) : []);

/**
 * Passkeys (WebAuthn). This service makes the challenges, checks the answers with @simplewebauthn/server and keeps
 * the credentials; deciding what a good answer means for a sign-in or a step-up is left to the callers. The domain
 * and the allowed origins come from the environment, never from the request.
 */
@Injectable()
export class PasskeysService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PasskeysService.name);
  readonly settings: WebAuthnSettings;
  private timer?: NodeJS.Timeout;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly audit: AuditService,
    config: ConfigService<Env, true>,
  ) {
    this.settings = webauthnSettings({
      NODE_ENV: config.get('NODE_ENV', { infer: true }),
      WEB_BASE_URL: config.get('WEB_BASE_URL', { infer: true }),
      MFA_ISSUER: config.get('MFA_ISSUER', { infer: true }),
      WEBAUTHN_RP_ID: config.get('WEBAUTHN_RP_ID', { infer: true }),
      WEBAUTHN_RP_NAME: config.get('WEBAUTHN_RP_NAME', { infer: true }),
      WEBAUTHN_ORIGINS: config.get('WEBAUTHN_ORIGINS', { infer: true }),
    });
  }

  onModuleInit(): void {
    this.timer = setInterval(() => void this.purge().catch((error: unknown) => this.logger.error('Could not purge passkey challenges', error instanceof Error ? error.stack : String(error))), PURGE_INTERVAL_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  private get passkeys() {
    return this.dataSource.getRepository(PasskeyEntity);
  }

  private get challenges() {
    return this.dataSource.getRepository(PasskeyChallengeEntity);
  }

  async purge(now = new Date()): Promise<number> {
    const result = await this.challenges.delete({ expiresAt: LessThan(new Date(now.getTime() - PURGE_AFTER_MS)) });
    return result.affected ?? 0;
  }

  // ---- the person's passkeys ------------------------------------------------------------------------------------

  private view(row: PasskeyEntity): PasskeyView {
    return {
      id: row.id,
      name: row.name,
      createdAt: row.createdAt.toISOString(),
      lastUsedAt: row.lastUsedAt ? row.lastUsedAt.toISOString() : null,
      deviceType: row.deviceType,
      backedUp: row.backedUp,
      transports: transportsOf(row),
    };
  }

  async list(userId: string): Promise<PasskeyView[]> {
    const rows = await this.passkeys.find({ where: { userId }, order: { createdAt: 'ASC' } });
    return rows.map((row) => this.view(row));
  }

  async count(userId: string): Promise<number> {
    return this.passkeys.countBy({ userId });
  }

  async rename(userId: string, id: string, name: string): Promise<PasskeyView> {
    const row = await this.owned(userId, id);
    const before = row.name;
    await this.passkeys.update({ id, userId }, { name });
    await this.audit.record({ action: 'auth:passkey-rename', outcome: 'success', actorId: userId, resourceType: 'users', resourceId: userId, details: { passkeyId: id, from: before, name } });
    return this.view({ ...row, name });
  }

  async remove(userId: string, id: string): Promise<void> {
    const row = await this.owned(userId, id);
    // A person with no password and no linked social account would lose their only way in.
    if ((await this.passkeys.countBy({ userId })) <= 1 && !(await this.hasOtherSignIn(userId))) {
      throw new ApiException(409, 'last_sign_in_method', 'This passkey is your only way to sign in. Set a password or link a social account first.');
    }
    const result = await this.passkeys.delete({ id, userId });
    if (result.affected !== 1) return;
    await this.audit.record({ action: 'auth:passkey-remove', outcome: 'success', actorId: userId, resourceType: 'users', resourceId: userId, details: { passkeyId: id, name: row.name } });
  }

  private async hasOtherSignIn(userId: string): Promise<boolean> {
    const user = await this.dataSource.getRepository(UserEntity).createQueryBuilder('u').addSelect('u.passwordHash').where('u.id = :id', { id: userId }).getOne();
    if (user?.passwordHash) return true;
    return (await this.dataSource.getRepository(UserIdentityEntity).countBy({ userId })) > 0;
  }

  /** Removes every passkey of a person (the recovery of a lost second factor does this). Returns how many. */
  async removeAll(userId: string): Promise<number> {
    const result = await this.passkeys.delete({ userId });
    return result.affected ?? 0;
  }

  private async owned(userId: string, id: string): Promise<PasskeyEntity> {
    const row = await this.passkeys.findOneBy({ id, userId });
    if (!row) throw new ApiException(404, 'not_found', 'Passkey not found');
    return row;
  }

  // ---- challenges -----------------------------------------------------------------------------------------------

  /** Stores a challenge for one ceremony; an earlier unanswered one of the same ceremony is dropped. */
  private async issue(purpose: PasskeyPurpose, binding: string, userId: string | null, challenge: string, now = new Date(), userHandle: string | null = null): Promise<void> {
    await this.challenges.delete({ purpose, binding });
    await this.challenges.insert({ id: newId(), purpose, binding, userId, challenge, userHandle, createdAt: now, expiresAt: new Date(now.getTime() + PASSKEY_CHALLENGE_TTL_SECONDS * 1000) });
  }

  /** The challenge of a ceremony, spent in the same step: it works for one answer, right or wrong, and then it is gone. */
  private async spend(purpose: PasskeyPurpose, binding: string, userId: string | null, now = new Date()): Promise<PasskeyChallengeEntity | null> {
    const rows = await this.challenges.find({ where: { purpose, binding }, order: { createdAt: 'DESC' }, take: 5 });
    const newest = rows[0];
    if (!newest) return null;
    const removed = await this.challenges.delete({ id: newest.id });
    if (rows.length > 1) await this.challenges.delete({ purpose, binding });
    if (removed.affected !== 1 || newest.expiresAt <= now) return null;
    if (userId !== null && newest.userId !== userId) return null;
    return newest;
  }

  // ---- adding a passkey -----------------------------------------------------------------------------------------

  async registrationOptions(user: AuthUser & { email: string }, displayName: string, now = new Date()): Promise<PublicKeyCredentialCreationOptionsJSON> {
    if (!user.sessionId) throw new ApiException(409, 'session_unknown', 'This sign-in has no session to keep. Sign in again.');
    const existing = await this.passkeys.find({ where: { userId: user.id }, order: { createdAt: 'ASC' } });
    if (existing.length >= MAX_PASSKEYS_PER_USER) {
      throw new ApiException(409, 'passkey_limit', `You can have up to ${MAX_PASSKEYS_PER_USER} passkeys. Remove one you no longer use first.`);
    }
    const handle = existing[0]?.userHandle ?? randomToken(32);
    const options = await generateRegistrationOptions({
      rpName: this.settings.rpName,
      rpID: this.settings.rpId,
      userName: user.email,
      userDisplayName: displayName,
      userID: Buffer.from(handle, 'base64url'),
      attestationType: 'none',
      timeout: PASSKEY_CHALLENGE_TTL_SECONDS * 1000,
      excludeCredentials: existing.map((row) => ({ id: row.credentialId, transports: transportsOf(row) })),
      authenticatorSelection: { residentKey: 'preferred', userVerification: 'preferred' },
      supportedAlgorithmIDs: ALGORITHMS,
    });
    await this.issue('register', user.sessionId, user.id, options.challenge, now, handle);
    return options;
  }

  async finishRegistration(user: AuthUser, name: string | undefined, response: RegistrationResponseJSON, now = new Date()): Promise<PasskeyView> {
    const fail = async (reason: PasskeyRefusal): Promise<never> => {
      await this.audit.record({ action: 'auth:passkey-add', outcome: 'denied', actorId: user.id, resourceType: 'users', resourceId: user.id, details: { reason } });
      throw refusal(reason);
    };
    if (!user.sessionId) return fail('expired');
    const spent = await this.spend('register', user.sessionId, user.id, now);
    if (!spent) return fail('expired');
    let verified;
    try {
      verified = await verifyRegistrationResponse({
        response,
        expectedChallenge: spent.challenge,
        expectedOrigin: this.settings.origins,
        expectedRPID: this.settings.rpId,
        requireUserVerification: false,
        supportedAlgorithmIDs: ALGORITHMS,
      });
    } catch (error) {
      return fail(classify(error));
    }
    if (!verified.verified) return fail('invalid');
    const { credential, credentialDeviceType, credentialBackedUp } = verified.registrationInfo;
    if (credential.id.length > MAX_CREDENTIAL_ID_LENGTH) return fail('invalid');

    const existing = await this.passkeys.find({ where: { userId: user.id }, order: { createdAt: 'ASC' } });
    if (existing.length >= MAX_PASSKEYS_PER_USER) throw new ApiException(409, 'passkey_limit', `You can have up to ${MAX_PASSKEYS_PER_USER} passkeys. Remove one you no longer use first.`);
    // The handle the options carried is the one the authenticator keeps; every later passkey of the person reuses it.
    const handle = existing[0]?.userHandle ?? spent.userHandle ?? randomToken(32);
    const row: PasskeyEntity = {
      id: newId(),
      userId: user.id,
      credentialId: credential.id,
      userHandle: handle,
      publicKey: Buffer.from(credential.publicKey).toString('base64url'),
      counter: credential.counter,
      transports: (credential.transports ?? response.response.transports ?? []).join(',').slice(0, 100) || null,
      deviceType: credentialDeviceType,
      backedUp: credentialBackedUp,
      name: name?.trim() || `Passkey ${existing.length + 1}`,
      createdAt: now,
      lastUsedAt: null,
    };
    try {
      await this.passkeys.insert(row);
    } catch (error) {
      if (isUniqueViolation(error)) throw new ApiException(409, 'passkey_exists', 'This passkey is already saved.');
      throw error;
    }
    await this.audit.record({
      action: 'auth:passkey-add',
      outcome: 'success',
      actorId: user.id,
      resourceType: 'users',
      resourceId: user.id,
      details: { passkeyId: row.id, name: row.name, deviceType: row.deviceType, backedUp: row.backedUp },
    });
    return this.view(row);
  }

  // ---- signing in -----------------------------------------------------------------------------------------------

  /** Options for a sign-in with no email typed. The ticket stays on the web server and comes back with the answer. */
  async loginOptions(now = new Date()): Promise<{ ticket: string; options: PublicKeyCredentialRequestOptionsJSON }> {
    const ticket = randomToken(32);
    const options = await generateAuthenticationOptions({ rpID: this.settings.rpId, userVerification: 'preferred', timeout: PASSKEY_CHALLENGE_TTL_SECONDS * 1000 });
    await this.issue('login', sha256Hex(ticket), null, options.challenge, now);
    return { ticket, options };
  }

  /** Options to use a passkey as a second factor or for a step-up: only the person's own passkeys, with user verification. */
  async sessionOptions(session: { id: string; userId: string }, purpose: 'mfa' | 'step_up', now = new Date()): Promise<PublicKeyCredentialRequestOptionsJSON> {
    const rows = await this.passkeys.find({ where: { userId: session.userId }, order: { createdAt: 'ASC' } });
    if (rows.length === 0) throw new ApiException(400, 'mfa_method_unavailable', 'This verification method is not available');
    const options = await generateAuthenticationOptions({
      rpID: this.settings.rpId,
      userVerification: 'required',
      timeout: PASSKEY_CHALLENGE_TTL_SECONDS * 1000,
      allowCredentials: rows.map((row) => ({ id: row.credentialId, transports: transportsOf(row) })),
    });
    await this.issue(purpose, session.id, session.userId, options.challenge, now);
    return options;
  }

  /** The answer to `loginOptions`. Whoever the passkey belongs to is found from it. */
  async checkLogin(ticket: string, response: AuthenticationResponseJSON, now = new Date()): Promise<PasskeyCheck> {
    const spent = await this.spend('login', sha256Hex(ticket), null, now);
    if (!spent) return { ok: false, reason: 'expired', error: refusal('expired'), userId: null };
    return this.check(spent.challenge, response, { userVerified: false }, null, now);
  }

  /** The answer to `sessionOptions`: it counts only when the passkey is the person's own and was verified by the device. */
  async checkSession(session: { id: string; userId: string }, purpose: 'mfa' | 'step_up', response: AuthenticationResponseJSON, now = new Date()): Promise<PasskeyCheck> {
    const spent = await this.spend(purpose, session.id, session.userId, now);
    if (!spent) return { ok: false, reason: 'expired', error: refusal('expired'), userId: session.userId };
    return this.check(spent.challenge, response, { userVerified: true }, session.userId, now);
  }

  private async check(challenge: string, response: AuthenticationResponseJSON, mode: { userVerified: boolean }, onlyUserId: string | null, now: Date): Promise<PasskeyCheck> {
    const id = typeof response?.id === 'string' ? response.id : '';
    const row = id && id.length <= MAX_CREDENTIAL_ID_LENGTH ? await this.passkeys.findOneBy({ credentialId: id }) : null;
    if (!row || (onlyUserId !== null && row.userId !== onlyUserId)) {
      return { ok: false, reason: 'unknown', error: refusal('unknown'), userId: onlyUserId };
    }
    const handle = response.response?.userHandle;
    if (typeof handle === 'string' && handle !== row.userHandle) {
      return { ok: false, reason: 'user-handle', error: refusal('invalid'), userId: row.userId };
    }
    let verified;
    try {
      verified = await verifyAuthenticationResponse({
        response,
        expectedChallenge: challenge,
        expectedOrigin: this.settings.origins,
        expectedRPID: this.settings.rpId,
        requireUserVerification: mode.userVerified,
        credential: { id: row.credentialId, publicKey: Buffer.from(row.publicKey, 'base64url'), counter: row.counter, transports: transportsOf(row) },
      });
    } catch (error) {
      const reason = classify(error);
      return { ok: false, reason, error: refusal(reason), userId: row.userId };
    }
    if (!verified.verified) return { ok: false, reason: 'invalid', error: refusal('invalid'), userId: row.userId };
    const info = verified.authenticationInfo;
    // Raise the counter only from the value that was checked: two answers racing on the same passkey cannot both win.
    const updated = await this.passkeys
      .createQueryBuilder()
      .update()
      .set({ counter: info.newCounter, lastUsedAt: now, backedUp: info.credentialBackedUp })
      .where('id = :id AND counter = :counter', { id: row.id, counter: row.counter })
      .updateEntity(false)
      .execute();
    if (updated.affected !== 1) return { ok: false, reason: 'counter-regression', error: refusal('counter-regression'), userId: row.userId };
    return { ok: true, passkey: { ...row, counter: info.newCounter, lastUsedAt: now }, userVerified: info.userVerified, backedUp: info.credentialBackedUp };
  }
}
