import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { InjectDataSource } from '@nestjs/typeorm';
import { MoreThan, type DataSource } from 'typeorm';
import { AuditService } from '../audit/audit.service.js';
import { randomToken, sha256Hex } from '../common/crypto/secrets.js';
import { ApiException } from '../common/http/api-exception.js';
import { currentRequest } from '../common/request-context.js';
import { webUrl } from '../common/web-url.js';
import { newId } from '../database/columns.js';
import { isUniqueViolation } from '../database/errors.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { maskEmail, maskPhone, normalizePhone } from '../notifications/phone.js';
import { UserEntity } from '../users/entities/user.entity.js';
import type { AuthUser } from './auth-user.js';
import { EmailVerificationTokenEntity } from './entities/account-tokens.entities.js';
import { UserSecuritySettingsEntity } from './entities/user-security.entities.js';
import { EmailVerificationPort } from './identity-ports.js';
import { OtpService } from './otp.service.js';
import { SecuritySettingsService } from './security-settings.service.js';
import { SignupService } from './signup.service.js';

const EMAIL_TOKEN_TTL_MS = 24 * 3600_000;
const RESENDS_PER_HOUR = 3;
const emailUnavailable = () => new ApiException(409, 'email_unavailable', 'This email address cannot be used.');
const invalidToken =() => new ApiException(400, 'invalid_token', 'The link is invalid or expired');

/** Email verification links and the SMS code that verifies a phone number. */
@Injectable()
export class ContactVerificationService extends EmailVerificationPort {
  private readonly logger = new Logger(ContactVerificationService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly otp: OtpService,
    private readonly notifications: NotificationsService,
    private readonly security: SecuritySettingsService,
    private readonly audit: AuditService,
    private readonly moduleRef: ModuleRef,
  ) {
    super();
  }

  private get tokens() {
    return this.dataSource.getRepository(EmailVerificationTokenEntity);
  }

  /** Creates a single-use link (older ones stop working) and emails it. */
  async send(user: { id: string; email: string; firstName: string }): Promise<void> {
    const token = randomToken(32);
    const now = new Date();
    await this.dataSource.transaction(async (manager) => {
      await manager
        .createQueryBuilder()
        .update(EmailVerificationTokenEntity)
        .set({ usedAt: now })
        .where('user_id = :userId AND used_at IS NULL', { userId: user.id })
        .execute();
      await manager.getRepository(EmailVerificationTokenEntity).insert({
        id: newId(),
        userId: user.id,
        tokenHash: sha256Hex(token),
        expiresAt: new Date(now.getTime() + EMAIL_TOKEN_TTL_MS),
        usedAt: null,
        requestedIp: currentRequest()?.ip ?? null,
        createdAt: now,
      });
    });
    await this.notifications.send({
      channel: 'email',
      to: user.email,
      userId: user.id,
      template: 'verify-email',
      data: { firstName: user.firstName, link: webUrl(`/verify-email#token=${token}`) },
    });
  }

  /** Signed-in user asks for a new link. Quietly does nothing for a verified email; at most 3 an hour. */
  async resend(actor: AuthUser): Promise<void> {
    const user = await this.dataSource.getRepository(UserEntity).findOneByOrFail({ id: actor.id });
    if (user.emailVerifiedAt) return;
    const recent = await this.tokens.countBy({ userId: user.id, createdAt: MoreThan(new Date(Date.now() - 3600_000)) });
    if (recent >= RESENDS_PER_HOUR) throw new ApiException(429, 'rate_limited', 'Too many requests, try again later', { headers: { 'Retry-After': '900' } });
    await this.send(user);
    await this.audit.record({ action: 'auth:email-verify-resend', outcome: 'success', actorId: user.id, resourceType: 'users', resourceId: user.id });
  }

  async verifyEmail(token: string): Promise<void> {
    const now = new Date();
    const row = await this.tokens.findOneBy({ tokenHash: sha256Hex(token) });
    if (!row || row.usedAt || row.expiresAt <= now) {
      await this.audit.record({ action: 'auth:email-verify', outcome: 'denied', actorId: row?.userId ?? null, resourceType: 'users', resourceId: row?.userId ?? null, details: { reason: 'invalid-token' } });
      throw invalidToken();
    }
    const claimed = await this.tokens
      .createQueryBuilder()
      .update()
      .set({ usedAt: now })
      .where('id = :id AND used_at IS NULL AND expires_at > :now', { id: row.id, now })
      .updateEntity(false)
      .execute();
    if (claimed.affected !== 1) throw invalidToken();
    await this.dataSource.getRepository(UserEntity).update({ id: row.userId }, { emailVerifiedAt: now });
    await this.audit.record({ action: 'auth:email-verify', outcome: 'success', actorId: row.userId, resourceType: 'users', resourceId: row.userId });
    try {
      await this.moduleRef.get(SignupService, { strict: false }).onEmailVerified(row.userId);
    } catch (error) {
      this.logger.error('Sign-up follow-up after email verification failed', error instanceof Error ? error.stack : error);
    }
  }

  async startPhone(actor: AuthUser, rawPhone: string) {
    const phone = normalizePhone(rawPhone);
    if (!phone) throw new BadRequestException('Enter the phone number in international format, for example +639171234567');
    if (!this.notifications.smsAllowed(phone)) throw new ApiException(400, 'mfa_method_unavailable', 'SMS codes cannot be sent to this phone number');
    await this.security.ensure(actor.id);
    await this.dataSource.getRepository(UserSecuritySettingsEntity).update({ userId: actor.id }, { pendingPhone: phone });
    const sent = await this.otp.send({ userId: actor.id, firstName: actor.firstName, purpose: 'verify_phone', channel: 'sms', destination: phone });
    await this.audit.record({ action: 'auth:phone-change', outcome: 'success', actorId: actor.id, resourceType: 'users', resourceId: actor.id, details: { stage: 'code-sent' } });
    return { target: maskPhone(phone), resendAfterSeconds: sent.resendAfterSeconds, expiresInSeconds: sent.expiresInSeconds };
  }

  async verifyPhone(actor: AuthUser, code: string): Promise<{ phone: string }> {
    const pending = (await this.dataSource.getRepository(UserSecuritySettingsEntity).findOneBy({ userId: actor.id }))?.pendingPhone;
    const bad = () => new ApiException(400, 'mfa_invalid', 'Invalid or expired code');
    if (!pending) throw bad();
    const result = await this.otp.verify({ userId: actor.id, purpose: 'verify_phone', channel: 'sms', destination: pending, code });
    if (!result.ok) {
      await this.audit.record({ action: 'auth:phone-verify', outcome: 'denied', actorId: actor.id, resourceType: 'users', resourceId: actor.id, details: { reason: result.reason } });
      throw result.reason === 'expired' ? new ApiException(400, 'otp_expired', 'The code expired, request a new one') : bad();
    }
    try {
      await this.dataSource.transaction(async (manager) => {
        await manager.getRepository(UserEntity).update({ id: actor.id }, { phone: pending, phoneVerifiedAt: new Date() });
        await manager.getRepository(UserSecuritySettingsEntity).update({ userId: actor.id }, { pendingPhone: null });
        await this.audit.record({ action: 'auth:phone-verify', outcome: 'success', actorId: actor.id, resourceType: 'users', resourceId: actor.id, details: { method: 'sms' } }, manager);
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw new BadRequestException('This phone number cannot be used');
      throw error;
    }
    await this.notifications
      .send({ channel: 'email', to: actor.email, userId: actor.id, template: 'mfa-changed', data: { firstName: actor.firstName, change: 'phone number verified (SMS codes enabled)', notMeLink: webUrl('/forgot-password') } })
      .catch(() => undefined);
    return { phone: maskPhone(pending) };
  }

  /** Sends a code to the NEW address; the email only changes once the code is confirmed. */
  async startEmail(actor: AuthUser, rawEmail: string) {
    const email = rawEmail.trim().toLowerCase();
    if (email === actor.email.trim().toLowerCase()) throw new BadRequestException('This is already your email address.');
    if (await this.dataSource.getRepository(UserEntity).existsBy({ email })) throw emailUnavailable();
    const sent = await this.otp.send({ userId: actor.id, firstName: actor.firstName, purpose: 'verify_email', channel: 'email', destination: email });
    await this.audit.record({ action: 'auth:email-change', outcome: 'success', actorId: actor.id, resourceType: 'users', resourceId: actor.id, details: { stage: 'code-sent', to: maskEmail(email) } });
    return { target: maskEmail(email), resendAfterSeconds: sent.resendAfterSeconds, expiresInSeconds: sent.expiresInSeconds };
  }

  async verifyEmailChange(actor: AuthUser, rawEmail: string, code: string): Promise<{ email: string }> {
    const email = rawEmail.trim().toLowerCase();
    const result = await this.otp.verify({ userId: actor.id, purpose: 'verify_email', channel: 'email', destination: email, code });
    if (!result.ok) {
      await this.audit.record({ action: 'auth:email-change', outcome: 'denied', actorId: actor.id, resourceType: 'users', resourceId: actor.id, details: { reason: result.reason } });
      throw result.reason === 'expired' ? new ApiException(400, 'otp_expired', 'The code expired, request a new one') : new ApiException(400, 'mfa_invalid', 'Invalid or expired code');
    }
    const oldEmail = actor.email;
    try {
      await this.dataSource.transaction(async (manager) => {
        await manager.getRepository(UserEntity).update({ id: actor.id }, { email, emailVerifiedAt: new Date() });
        await this.audit.record({ action: 'auth:email-change', outcome: 'success', actorId: actor.id, resourceType: 'users', resourceId: actor.id, details: { from: maskEmail(oldEmail), to: maskEmail(email) } }, manager);
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw emailUnavailable();
      throw error;
    }
    await this.notifications
      .send({ channel: 'email', to: oldEmail, userId: actor.id, template: 'mfa-changed', data: { firstName: actor.firstName, change: `email address changed to ${maskEmail(email)}`, notMeLink: webUrl('/forgot-password') } })
      .catch(() => undefined);
    return { email };
  }
}
