import type { ConfigService } from '@nestjs/config';
import type { DataSource } from 'typeorm';
import { ApiException } from '../common/http/api-exception.js';
import { runWithRequestContext } from '../common/request-context.js';
import type { Env } from '../config/env.js';
import { FeatureDisabledException } from '../settings/feature.js';
import type { NotificationsService, SendInput } from '../notifications/notifications.service.js';
import { EMAIL_SIGN_IN_CODES_PER_HOUR, OTP_LIMITS, OTP_MAX_ATTEMPTS, OtpService } from './otp.service.js';

type Row = Record<string, any>;

class FakeChallenges {
  rows: Row[] = [];
  /** Extra hourly and daily totals on top of what the rows add up to. */
  sums = { userId: 0, destinationHash: 0, ip: 0, channel: 0 };
  daySums = { userId: 0, destinationHash: 0, ip: 0, channel: 0 };
  insert = vi.fn(async (row: Row) => void this.rows.push({ ...row }));
  update = vi.fn(async (criteria: Row, changes: Row) => {
    for (const row of this.rows.filter((r) => r.id === criteria.id)) Object.assign(row, changes);
  });
  delete = vi.fn(async () => undefined);
  findOne = vi.fn(async () => this.rows.filter((r) => !r.consumedAt).at(-1));
  createQueryBuilder() {
    const state: Row = {};
    const qb = {
      select: () => qb,
      update: () => qb,
      set: (values: Row) => ((state.values = values), qb),
      where: (_sql: string, params: Row) => {
        if (params.since) state.since = params.since as Date;
        else state.params = params;
        return qb;
      },
      andWhere: (sql: string, params: Row) => {
        if (/c\.purpose IN/.test(sql)) {
          state.purposes = params.purposes as string[];
          return qb;
        }
        const column = /c\.(\w+) =/.exec(sql)![1]!;
        (state.conds ??= {})[column] = params[column];
        return qb;
      },
      updateEntity: () => qb,
      getRawOne: async () => {
        const since = state.since as Date;
        const conds = Object.entries((state.conds ?? {}) as Row);
        const purposes = state.purposes as string[] | undefined;
        const fromRows = this.rows
          .filter((r) => r.lastSentAt >= since && conds.every(([column, value]) => r[column] === value))
          .filter((r) => !purposes || purposes.includes(r.purpose))
          .reduce((sum, r) => sum + r.sentCount, 0);
        const daily = Date.now() - since.getTime() > 2 * 3_600_000;
        // The channel comes along with every limit; on its own it is the SMS budget.
        const keys = conds.map(([column]) => column).filter((column, _i, all) => column !== 'channel' || all.length === 1);
        const extra = keys.length === 1 ? (daily ? this.daySums : this.sums)[keys[0] as keyof FakeChallenges['sums']] : 0;
        return { total: fromRows + extra };
      },
      execute: async () => {
        const row = this.rows.find((r) => r.id === state.params.id);
        if (!row || row.consumedAt) return { affected: 0 };
        if (state.values.attempts) {
          if (row.attempts >= row.maxAttempts) return { affected: 0 };
          row.attempts += 1;
        }
        if (state.values.consumedAt) row.consumedAt = state.values.consumedAt;
        return { affected: 1 };
      },
    };
    return qb;
  }
}

function setup(sendStatus: 'sent' | 'failed' = 'sent', error?: string, smsMaxPerHour = 500, limitsEnabled = true) {
  const challenges = new FakeChallenges();
  const sent: SendInput[] = [];
  const notifications = {
    send: vi.fn(async (input: SendInput) => {
      sent.push(input);
      return { id: 'n1', status: sendStatus, provider: null, error };
    }),
  };
  const service = new OtpService(
    { getRepository: () => challenges } as unknown as DataSource,
    notifications as unknown as NotificationsService,
    { get: (key: string) => ({ OTP_SMS_MAX_PER_HOUR: smsMaxPerHour, OTP_LIMITS_ENABLED: limitsEnabled })[key] ?? 'p'.repeat(40) } as unknown as ConfigService<Env, true>,
  );
  return { service, challenges, sent, notifications };
}

const login = { userId: 'u1', purpose: 'login' as const, channel: 'sms' as const, destination: '+639171234567', sessionId: 's1' };
const verifyInput = { userId: 'u1', purpose: 'login' as const, channel: 'sms' as const, sessionId: 's1' };
const codeOf = (sent: SendInput[]) => String(sent.at(-1)!.data.code);
const errorCode = (error: unknown) => ((error as ApiException).getResponse() as { errorCode: string }).errorCode;

describe('OtpService.send', () => {
  it('sends a six-digit code and stores only a keyed hash', async () => {
    const { service, challenges, sent } = setup();
    const result = await service.send(login);
    expect(result).toMatchObject({ resendAfterSeconds: 60, expiresInSeconds: 300 });
    expect(codeOf(sent)).toMatch(/^\d{6}$/);
    const row = challenges.rows[0]!;
    expect(row.codeHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(row)).not.toContain(codeOf(sent));
    expect(row.destinationHash).not.toContain('639171234567');
    expect(row).toMatchObject({ attempts: 0, maxAttempts: 5, sentCount: 1 });
    expect(row.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(300_000);
  });

  it('asks the user to wait inside the 60 second cooldown', async () => {
    const { service, sent } = setup();
    await service.send(login);
    const error = await service.send(login).catch((e: unknown) => e);
    expect(errorCode(error)).toBe('otp_cooldown');
    expect((error as ApiException).getStatus()).toBe(429);
    expect(sent).toHaveLength(1);
  });

  it('reuses the challenge after the cooldown and keeps the attempts', async () => {
    const { service, challenges, sent } = setup();
    await service.send(login);
    const first = codeOf(sent);
    challenges.rows[0]!.lastSentAt = new Date(Date.now() - 61_000);
    challenges.rows[0]!.attempts = 2;
    await service.send(login);
    expect(challenges.rows).toHaveLength(1);
    expect(challenges.rows[0]).toMatchObject({ sentCount: 2, attempts: 2 });
    expect(await service.verify({ ...verifyInput, code: first })).toEqual(first === codeOf(sent) ? { ok: true } : { ok: false, reason: 'invalid' });
  });

  it.each([
    ['userId', OTP_LIMITS.perUserPerHour],
    ['destinationHash', OTP_LIMITS.perDestinationPerHour],
    ['ip', OTP_LIMITS.perIpPerHour],
  ] as const)('limits sends per %s', async (key, limit) => {
    const { service, challenges, sent } = setup();
    challenges.sums[key] = limit;
    const error = await runWithRequestContext({ requestId: 'r', ip: '10.0.0.1', userAgent: 'ua' }, () => service.send(login)).catch((e: unknown) => e);
    expect((error as ApiException).getStatus()).toBe(429);
    expect(sent).toHaveLength(0);
  });

  it('sends past every limit only when the limits are switched off for local testing', async () => {
    const { service, challenges, sent } = setup('sent', undefined, 1, false);
    challenges.sums = { userId: 1000, destinationHash: 1000, ip: 1000, channel: 1000 };
    challenges.daySums = { ...challenges.sums };
    await service.send(login);
    expect(sent).toHaveLength(1);
  });

  it('lengthens the resend cooldown 60, 120, 300, 900 seconds and caps it', async () => {
    const { service, challenges } = setup();
    const ageRow = (seconds: number) => (challenges.rows[0]!.lastSentAt = new Date(Date.now() - seconds * 1000));
    expect((await service.send(login)).resendAfterSeconds).toBe(60);
    ageRow(61);
    expect((await service.send(login)).resendAfterSeconds).toBe(120);
    ageRow(61);
    const early = (await service.send(login).catch((e: unknown) => e)) as ApiException;
    expect(errorCode(early)).toBe('otp_cooldown');
    expect(early.getResponse()).toMatchObject({ extra: { resendAfterSeconds: 59 }, headers: { 'Retry-After': '59' } });
    ageRow(121);
    expect((await service.send(login)).resendAfterSeconds).toBe(300);
    ageRow(200);
    expect(errorCode(await service.send(login).catch((e: unknown) => e))).toBe('otp_cooldown');
    ageRow(301);
    expect((await service.send(login)).resendAfterSeconds).toBe(900);
    ageRow(500);
    expect(errorCode(await service.send(login).catch((e: unknown) => e))).toBe('otp_cooldown');
    ageRow(901);
    expect((await service.send(login)).resendAfterSeconds).toBe(900);
  });

  it.each([
    ['userId', OTP_LIMITS.perUserPerDay],
    ['destinationHash', OTP_LIMITS.perDestinationPerDay],
  ] as const)('limits sends per %s over a day', async (key, limit) => {
    const { service, challenges, sent } = setup();
    challenges.daySums[key] = limit;
    const error = (await service.send(login).catch((e: unknown) => e)) as ApiException;
    expect(error.getStatus()).toBe(429);
    expect(errorCode(error)).toBe('rate_limited');
    expect(error.getResponse()).toMatchObject({ headers: { 'Retry-After': '3600' } });
    expect(sent).toHaveLength(0);
  });

  describe('limit groups', () => {
    /** A finished challenge sent a moment ago, so it counts toward the limits but is not reused. */
    const pastSend = (service: OtpService, purpose: string, destination: string) => ({
      id: `${purpose}-${destination}-${Math.random()}`,
      userId: 'u1',
      purpose,
      channel: 'sms',
      sessionId: null,
      destinationHash: service.destinationHash(destination),
      ip: null,
      sentCount: 1,
      attempts: 1,
      maxAttempts: 5,
      lastSentAt: new Date(),
      expiresAt: new Date(Date.now() + 300_000),
      consumedAt: new Date(),
    });

    it('never lets codes for a new email or phone block signing in', async () => {
      const { service, challenges, sent } = setup();
      for (let i = 0; i < OTP_LIMITS.perUserPerHour; i++) challenges.rows.push(pastSend(service, i % 2 ? 'verify_phone' : 'verify_email', `+6391700000${i}`));
      await service.send(login);
      expect(sent).toHaveLength(1);
    });

    it('never lets sign-in codes block confirming a new phone', async () => {
      const { service, challenges, sent } = setup();
      for (let i = 0; i < OTP_LIMITS.perUserPerHour; i++) challenges.rows.push(pastSend(service, i % 2 ? 'step_up' : 'login', `+6391700000${i}`));
      await service.send({ userId: 'u1', purpose: 'verify_phone', channel: 'sms', destination: '+639179999999' });
      expect(sent).toHaveLength(1);
    });

    it('never lets email codes use up the SMS allowance', async () => {
      const { service, challenges, sent } = setup();
      for (let i = 0; i < OTP_LIMITS.perUserPerDay; i++) challenges.rows.push({ ...pastSend(service, 'login', 'a@example.com'), channel: 'email' });
      await service.send(login);
      expect(sent).toHaveLength(1);
    });

    it('still limits each group on its own', async () => {
      const { service, challenges, sent } = setup();
      for (let i = 0; i < OTP_LIMITS.perUserPerHour; i++) challenges.rows.push(pastSend(service, 'step_up', `+6391700000${i}`));
      const error = (await service.send(login).catch((e: unknown) => e)) as ApiException;
      expect(errorCode(error)).toBe('rate_limited');
      expect(sent).toHaveLength(0);
    });
  });

  describe('email', () => {
    const email = { ...login, channel: 'email' as const, destination: 'a@example.com' };

    it.each(['login', 'step_up'] as const)('does not apply the SMS limits to %s codes', async (purpose) => {
      const { service, challenges, sent } = setup();
      challenges.sums = { userId: EMAIL_SIGN_IN_CODES_PER_HOUR - 1, destinationHash: 1000, ip: 1000, channel: 1000 };
      challenges.daySums = { userId: 1000, destinationHash: 1000, ip: 1000, channel: 1000 };
      await runWithRequestContext({ requestId: 'r', ip: '10.0.0.1', userAgent: 'ua' }, () => service.send({ ...email, purpose }));
      expect(sent).toHaveLength(1);
    });

    it('stops a mailbox from being flooded through many parallel sign-ins', async () => {
      const { service, challenges, sent } = setup();
      challenges.sums.userId = EMAIL_SIGN_IN_CODES_PER_HOUR;
      expect(errorCode(await service.send(email).catch((e: unknown) => e))).toBe('rate_limited');
      expect(sent).toHaveLength(0);
    });

    it('keeps a flat 60 second wait between codes', async () => {
      const { service, challenges, sent } = setup();
      for (let i = 1; i <= 8; i++) {
        expect((await service.send(email)).resendAfterSeconds).toBe(60);
        expect(errorCode(await service.send(email).catch((e: unknown) => e))).toBe('otp_cooldown');
        expect(sent).toHaveLength(i);
        challenges.rows[0]!.lastSentAt = new Date(Date.now() - 61_000);
      }
    });

    it.each(['userId', 'destinationHash', 'ip'] as const)('still limits confirming a new address per %s', async (key) => {
      const { service, challenges, sent } = setup();
      challenges.sums[key] = 1000;
      const send = () => service.send({ userId: 'u1', purpose: 'verify_email', channel: 'email', destination: 'new@example.com' });
      const error = await runWithRequestContext({ requestId: 'r', ip: '10.0.0.1', userAgent: 'ua' }, send).catch((e: unknown) => e);
      expect(errorCode(error)).toBe('rate_limited');
      expect(sent).toHaveLength(0);
    });
  });

  it('allows a send just under the daily caps', async () => {
    const { service, challenges, sent } = setup();
    challenges.daySums.userId = OTP_LIMITS.perUserPerDay - 1;
    challenges.daySums.destinationHash = OTP_LIMITS.perDestinationPerDay - 1;
    await service.send(login);
    expect(sent).toHaveLength(1);
  });

  it('blocks SMS but not email once the SMS budget is used up', async () => {
    const { service, challenges, sent } = setup('sent', undefined, 3);
    challenges.sums.channel = 3;
    const error = (await service.send(login).catch((e: unknown) => e)) as ApiException;
    expect(error.getStatus()).toBe(503);
    expect(errorCode(error)).toBe('otp_delivery_failed');
    expect((error.getResponse() as { message: string }).message).toBe('We could not send the code right now. Try another method.');
    expect(sent).toHaveLength(0);
    expect(challenges.rows).toHaveLength(0);
    await service.send({ ...login, channel: 'email', destination: 'a@example.com' });
    expect(sent).toHaveLength(1);
  });

  it('sends SMS while under the budget', async () => {
    const { service, challenges, sent } = setup('sent', undefined, 3);
    challenges.sums.channel = 2;
    await service.send(login);
    expect(sent).toHaveLength(1);
  });

  it('turns a failed delivery into an error and burns the challenge', async () => {
    const { service, challenges } = setup('failed');
    const error = await service.send(login).catch((e: unknown) => e);
    expect(errorCode(error)).toBe('otp_delivery_failed');
    expect(challenges.rows[0]!.consumedAt).toBeInstanceOf(Date);
  });

  it('fails fast when the channel is switched off', async () => {
    const { service } = setup('failed', 'feature_disabled');
    await expect(service.send(login)).rejects.toBeInstanceOf(FeatureDisabledException);
  });

  it('reports a country that cannot receive SMS', async () => {
    const { service } = setup('failed', 'country_not_allowed');
    expect(errorCode(await service.send(login).catch((e: unknown) => e))).toBe('mfa_method_unavailable');
  });
});

describe('OtpService.verify', () => {
  it('accepts the right code once', async () => {
    const { service, sent } = setup();
    await service.send(login);
    const code = codeOf(sent);
    expect(await service.verify({ ...verifyInput, code })).toEqual({ ok: true });
    expect(await service.verify({ ...verifyInput, code })).toEqual({ ok: false, reason: 'invalid' });
  });

  it('counts wrong codes and locks the challenge after five tries, even for the right code', async () => {
    const { service, challenges, sent } = setup();
    await service.send(login);
    const code = codeOf(sent);
    const wrong = code === '000000' ? '111111' : '000000';
    for (let i = 0; i < OTP_MAX_ATTEMPTS; i++) expect(await service.verify({ ...verifyInput, code: wrong })).toEqual({ ok: false, reason: 'invalid' });
    expect(challenges.rows[0]!.attempts).toBe(5);
    expect(await service.verify({ ...verifyInput, code })).toEqual({ ok: false, reason: 'invalid' });
  });

  it('reports an expired code', async () => {
    const { service, challenges, sent } = setup();
    await service.send(login);
    challenges.rows[0]!.expiresAt = new Date(Date.now() - 1000);
    expect(await service.verify({ ...verifyInput, code: codeOf(sent) })).toEqual({ ok: false, reason: 'expired' });
  });

  it('refuses when nothing was sent', async () => {
    expect(await setup().service.verify({ ...verifyInput, code: '123456' })).toEqual({ ok: false, reason: 'invalid' });
  });

  it('binds a code to its destination when one is given', async () => {
    const { service, sent } = setup();
    await service.send({ ...login, purpose: 'verify_phone', sessionId: null });
    const base = { userId: 'u1', purpose: 'verify_phone' as const, channel: 'sms' as const, code: codeOf(sent) };
    expect(await service.verify({ ...base, destination: '+639179999999' })).toEqual({ ok: false, reason: 'invalid' });
    expect(await service.verify({ ...base, destination: '+639171234567' })).toEqual({ ok: true });
  });

  it('does not accept a code for another purpose or user', async () => {
    const { service, challenges, sent } = setup();
    await service.send(login);
    const code = codeOf(sent);
    challenges.rows[0]!.purpose = 'step_up';
    expect(await service.verify({ ...verifyInput, code })).toEqual({ ok: false, reason: 'invalid' });
    challenges.rows[0]!.purpose = 'login';
    challenges.rows[0]!.userId = 'u2';
    expect(await service.verify({ ...verifyInput, code })).toEqual({ ok: false, reason: 'invalid' });
  });
});
