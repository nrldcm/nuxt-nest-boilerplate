import { BadRequestException, ConflictException } from '@nestjs/common';
import type { PasswordHasher } from '@nestjs/authentication';
import type { SessionsService } from './sessions/sessions.service.js';
import type { AuditService } from '../audit/audit.service.js';
import { UserEntity } from '../users/entities/user.entity.js';
import { PasswordResetTokenEntity } from './entities/account-tokens.entities.js';
import { MfaSessionEntity } from './entities/user-security.entities.js';
import { fakeDb, type Row } from './identity-test-support.js';
import type { NotifierPort } from './identity-ports.js';
import { sha256Hex } from './oauth/oauth-crypto.js';
import { PasswordResetService, RESET_TOKEN_TTL_MS } from './password-reset.service.js';
import { RateLimitedException } from './rate-limited.exception.js';

vi.mock('../common/web-url.js', () => ({ webUrl: (path: string) => `https://web.example.com${path}` }));

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function setup() {
  const db = fakeDb(UserEntity, PasswordResetTokenEntity, MfaSessionEntity);
  const users = db.table(UserEntity);
  const tokens = db.table(PasswordResetTokenEntity);
  users.rows.push({ id: 'u1', email: 'ann@example.com', firstName: 'Ann', lastName: 'Lee', status: 'active', phone: '+639171234567', phoneVerifiedAt: new Date() });
  users.rows.push({ id: 'u2', email: 'pending@example.com', firstName: 'Pen', lastName: 'Ding', status: 'pending' });
  tokens.onUpdate = (values, params, sql) => {
    let affected = 0;
    for (const row of tokens.rows) {
      const own = params.id ? row.id === params.id : row.userId === params.userId;
      const open = row.usedAt === null && (!sql.includes('expires_at') || row.expiresAt > params.now);
      if (own && open) {
        Object.assign(row, values);
        affected++;
      }
    }
    return affected;
  };
  const audit = { record: vi.fn(async (_entry: unknown, _manager?: unknown) => undefined) };
  const hasher = { hash: vi.fn(async (p: string) => `hashed:${p}`) };
  const tokenService = { revokeAll: vi.fn(async (_id: string) => undefined) };
  const notifier = { send: vi.fn(async (_input: unknown) => undefined) };
  const service = new PasswordResetService(
    db.dataSource,
    audit as unknown as AuditService,
    hasher as unknown as PasswordHasher,
    tokenService as unknown as SessionsService,
    notifier as unknown as NotifierPort,
  );
  const issuedToken = (): string => {
    const call = notifier.send.mock.calls.at(-1)![0] as { data: { link: string } };
    return new URL(call.data.link).hash.replace('#token=', '');
  };
  return { service, users, tokens, audit, hasher, tokenService, notifier, issuedToken, db };
}

describe('PasswordResetService.forgot', () => {
  it('stores only the hash and mails a link with the token in the fragment', async () => {
    const { service, tokens, notifier, issuedToken } = setup();
    await service.forgot('ann@example.com', '1.1.1.1');
    await flush();
    const token = issuedToken();
    expect(token.length).toBeGreaterThanOrEqual(43);
    expect(tokens.rows).toHaveLength(1);
    expect(tokens.rows[0]).toMatchObject({ userId: 'u1', tokenHash: sha256Hex(token), usedAt: null, requestedIp: '1.1.1.1' });
    expect(JSON.stringify(tokens.rows)).not.toContain(token);
    expect(tokens.rows[0]!.expiresAt.getTime() - tokens.rows[0]!.createdAt.getTime()).toBe(RESET_TOKEN_TTL_MS);
    const mail = notifier.send.mock.calls[0]![0] as { template: string; to: string; data: { link: string } };
    expect(mail).toMatchObject({ template: 'password-reset', to: 'ann@example.com' });
    expect(new URL(mail.data.link).search).toBe('');
  });

  it('does nothing for unknown or inactive accounts, with the same outcome for the caller', async () => {
    const { service, tokens, notifier } = setup();
    await expect(service.forgot('nobody@example.com', '1.1.1.1')).resolves.toBeUndefined();
    await expect(service.forgot('pending@example.com', '1.1.1.1')).resolves.toBeUndefined();
    await flush();
    expect(tokens.rows).toHaveLength(0);
    expect(notifier.send).not.toHaveBeenCalled();
  });

  it('invalidates the earlier tokens of the user', async () => {
    const { service, tokens } = setup();
    await service.forgot('ann@example.com', '1.1.1.1');
    await flush();
    await service.forgot('ann@example.com', '1.1.1.1');
    await flush();
    expect(tokens.rows.map((r) => r.usedAt !== null)).toEqual([true, false]);
  });

  it('drops requests beyond 3 per hour per email without telling the caller', async () => {
    const { service, tokens, notifier } = setup();
    for (let i = 0; i < 5; i++) {
      await expect(service.forgot('ann@example.com', `10.0.0.${i}`)).resolves.toBeUndefined();
      await flush();
    }
    expect(tokens.rows).toHaveLength(3);
    expect(notifier.send).toHaveBeenCalledTimes(3);
  });

  it('answers 429 with a retry time beyond 10 per hour per IP', async () => {
    const { service } = setup();
    for (let i = 0; i < 10; i++) await service.forgot(`user${i}@example.com`, '9.9.9.9');
    const error = await service.forgot('another@example.com', '9.9.9.9').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RateLimitedException);
    expect((error as RateLimitedException).retryAfterSeconds).toBeGreaterThan(0);
    await expect(service.forgot('another@example.com', '8.8.8.8')).resolves.toBeUndefined();
  });
});

describe('PasswordResetService.reset', () => {
  const NEW_PASSWORD = 'Brand-New-Passw0rd!';

  async function issue(ctx: ReturnType<typeof setup>): Promise<string> {
    await ctx.service.forgot('ann@example.com', '1.1.1.1');
    await flush();
    return ctx.issuedToken();
  }

  it('sets the password, revokes sessions and other tokens, and notifies by email and SMS', async () => {
    const ctx = setup();
    const token = await issue(ctx);
    ctx.tokens.rows.push({ id: 'other', userId: 'u1', tokenHash: 'x', expiresAt: new Date(Date.now() + 60_000), usedAt: null });
    ctx.db.table(MfaSessionEntity).onUpdate = () => 1;

    await ctx.service.reset(token, NEW_PASSWORD);

    const user = ctx.users.rows[0]!;
    expect(user).toMatchObject({ passwordHash: `hashed:${NEW_PASSWORD}`, failedLoginCount: 0, lockedUntil: null });
    expect(user.sessionsValidAfter).toBeInstanceOf(Date);
    expect(user.passwordChangedAt).toBeInstanceOf(Date);
    expect(ctx.tokenService.revokeAll).toHaveBeenCalledWith('u1', 'password_changed');
    expect(ctx.tokens.rows.every((r: Row) => r.usedAt !== null)).toBe(true);
    const sent = ctx.notifier.send.mock.calls.map(([m]) => m as { channel: string; template: string });
    expect(sent.slice(-2)).toEqual([
      expect.objectContaining({ channel: 'email', template: 'password-changed' }),
      expect.objectContaining({ channel: 'sms', template: 'password-changed' }),
    ]);
    expect(ctx.audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'auth:password-reset', outcome: 'success', resourceType: 'users', resourceId: 'u1' }), expect.anything());
  });

  it('works once', async () => {
    const ctx = setup();
    const token = await issue(ctx);
    ctx.db.table(MfaSessionEntity).onUpdate = () => 0;
    await ctx.service.reset(token, NEW_PASSWORD);
    await expect(ctx.service.reset(token, 'Another-Passw0rd!x')).rejects.toMatchObject({ response: { errorCode: 'invalid_token' } });
    expect(ctx.hasher.hash).toHaveBeenCalledTimes(1);
  });

  it('rejects unknown and expired tokens identically', async () => {
    const ctx = setup();
    const token = await issue(ctx);
    ctx.tokens.rows[0]!.expiresAt = new Date(Date.now() - 1000);
    for (const candidate of [token, 'unknown-token-value-0123456789']) {
      const error = await ctx.service.reset(candidate, NEW_PASSWORD).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(BadRequestException);
      expect((error as BadRequestException).getResponse()).toMatchObject({ errorCode: 'invalid_token' });
    }
    expect(ctx.tokenService.revokeAll).not.toHaveBeenCalled();
  });

  it('rejects the token of a user who is no longer active', async () => {
    const ctx = setup();
    const token = await issue(ctx);
    ctx.users.rows[0]!.status = 'suspended';
    await expect(ctx.service.reset(token, NEW_PASSWORD)).rejects.toMatchObject({ response: { errorCode: 'invalid_token' } });
  });

  it('applies the password policy without burning the token', async () => {
    const ctx = setup();
    ctx.users.rows[0]!.firstName = 'Annabel';
    const token = await issue(ctx);
    await expect(ctx.service.reset(token, 'Annabel-Passw0rd!x')).rejects.toBeInstanceOf(ConflictException);
    expect(ctx.tokens.rows[0]!.usedAt).toBeNull();
  });

  it('skips the SMS when no phone is verified', async () => {
    const ctx = setup();
    ctx.users.rows[0]!.phoneVerifiedAt = null;
    const token = await issue(ctx);
    ctx.db.table(MfaSessionEntity).onUpdate = () => 0;
    await ctx.service.reset(token, NEW_PASSWORD);
    expect(ctx.notifier.send.mock.calls.filter(([m]) => (m as { channel: string }).channel === 'sms')).toHaveLength(0);
  });
});
