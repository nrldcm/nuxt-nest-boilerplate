import { BadRequestException } from '@nestjs/common';
import type { ModuleRef } from '@nestjs/core';
import { QueryFailedError } from 'typeorm';
import type { AuditService } from '../audit/audit.service.js';
import type { NotificationsService } from '../notifications/notifications.service.js';
import { UserEntity } from '../users/entities/user.entity.js';
import type { AuthUser } from './auth-user.js';
import { ContactVerificationService } from './contact-verification.service.js';
import { fakeDb } from './identity-test-support.js';
import type { OtpService, OtpVerifyResult } from './otp.service.js';
import type { SecuritySettingsService } from './security-settings.service.js';

vi.mock('../common/web-url.js', () => ({ webUrl: (path: string) => `https://web.example.com${path}` }));

const actor = { id: 'u1', email: 'ann@example.com', firstName: 'Ann' } as AuthUser;

function setup() {
  const db = fakeDb(UserEntity);
  const users = db.table(UserEntity);
  users.rows.push({ id: 'u1', email: 'ann@example.com', emailVerifiedAt: null });
  users.rows.push({ id: 'u2', email: 'bob@example.com', emailVerifiedAt: new Date() });
  const otp = {
    send: vi.fn(async (_input: unknown) => ({ resendAfterSeconds: 30, expiresInSeconds: 300 })),
    verify: vi.fn(async (_input: unknown): Promise<OtpVerifyResult> => ({ ok: true })),
  };
  const notifications = { send: vi.fn(async (_input: unknown) => undefined) };
  const audit = { record: vi.fn(async (_entry: unknown, _manager?: unknown) => undefined) };
  const service = new ContactVerificationService(
    db.dataSource,
    otp as unknown as OtpService,
    notifications as unknown as NotificationsService,
    {} as SecuritySettingsService,
    audit as unknown as AuditService,
    {} as ModuleRef,
  );
  return { service, users, otp, notifications, audit };
}

describe('ContactVerificationService.startEmail', () => {
  it('sends the code to the normalized new address and reports a masked target', async () => {
    const { service, otp, audit } = setup();
    const result = await service.startEmail(actor, '  New.Address@Example.com ');
    expect(otp.send).toHaveBeenCalledWith({ userId: 'u1', firstName: 'Ann', purpose: 'verify_email', channel: 'email', destination: 'new.address@example.com' });
    expect(result).toEqual({ target: 'n•••@example.com', resendAfterSeconds: 30, expiresInSeconds: 300 });
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'auth:email-change', outcome: 'success', details: { stage: 'code-sent', to: 'n•••@example.com' } }));
  });

  it('rejects the current address, ignoring case', async () => {
    const { service, otp } = setup();
    await expect(service.startEmail(actor, 'ANN@example.com')).rejects.toThrow(BadRequestException);
    expect(otp.send).not.toHaveBeenCalled();
  });

  it('rejects an address another user has, with the plain wording', async () => {
    const { service, otp } = setup();
    await expect(service.startEmail(actor, 'bob@example.com')).rejects.toMatchObject({ status: 409, response: { message: 'This email address cannot be used.' } });
    expect(otp.send).not.toHaveBeenCalled();
  });
});

describe('ContactVerificationService.verifyEmailChange', () => {
  it('updates the email, marks it verified, audits and notifies the old address', async () => {
    const { service, users, otp, notifications, audit } = setup();
    const result = await service.verifyEmailChange(actor, ' New@Example.com', '123456');
    expect(result).toEqual({ email: 'new@example.com' });
    expect(otp.verify).toHaveBeenCalledWith({ userId: 'u1', purpose: 'verify_email', channel: 'email', destination: 'new@example.com', code: '123456' });
    expect(users.rows[0]).toMatchObject({ email: 'new@example.com' });
    expect(users.rows[0]!.emailVerifiedAt).toBeInstanceOf(Date);
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'auth:email-change', outcome: 'success', details: { from: 'a•••@example.com', to: 'n•••@example.com' } }), expect.anything());
    expect(notifications.send).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'ann@example.com', template: 'mfa-changed', data: expect.objectContaining({ change: 'email address changed to n•••@example.com', notMeLink: 'https://web.example.com/forgot-password' }) }),
    );
  });

  it('fails for a wrong code or destination and changes nothing', async () => {
    const { service, users, otp, notifications, audit } = setup();
    otp.verify.mockResolvedValue({ ok: false, reason: 'invalid' });
    await expect(service.verifyEmailChange(actor, 'other@example.com', '000000')).rejects.toMatchObject({ status: 400, response: { errorCode: 'mfa_invalid', message: 'Invalid or expired code' } });
    expect(users.rows[0]).toMatchObject({ email: 'ann@example.com' });
    expect(notifications.send).not.toHaveBeenCalled();
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'denied', details: { reason: 'invalid' } }));
  });

  it('reports an expired code', async () => {
    const { service, otp } = setup();
    otp.verify.mockResolvedValue({ ok: false, reason: 'expired' });
    await expect(service.verifyEmailChange(actor, 'new@example.com', '123456')).rejects.toMatchObject({ status: 400, response: { errorCode: 'otp_expired' } });
  });

  it('turns a unique violation into a 409 and sends no notice', async () => {
    const { service, users, notifications } = setup();
    const driverError = Object.assign(new Error('duplicate key'), { code: '23505' });
    users.update.mockRejectedValueOnce(new QueryFailedError('UPDATE', [], driverError));
    await expect(service.verifyEmailChange(actor, 'bob@example.com', '123456')).rejects.toMatchObject({ status: 409, response: { message: 'This email address cannot be used.' } });
    expect(notifications.send).not.toHaveBeenCalled();
  });
});
