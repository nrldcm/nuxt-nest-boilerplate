import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import { IsNull, LessThan, MoreThan, type DataSource } from 'typeorm';
import { hmacHex, randomOtp, safeEqual } from '../common/crypto/secrets.js';
import { ApiException } from '../common/http/api-exception.js';
import { currentRequest } from '../common/request-context.js';
import type { Env } from '../config/env.js';
import { newId } from '../database/columns.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { FeatureDisabledException } from '../settings/feature.js';
import {
  OtpChallengeEntity,
  type MfaContext,
  type OtpChannel,
  type OtpPurpose,
} from './entities/user-security.entities.js';

export const OTP_TTL_SECONDS = 300;
export const OTP_MAX_ATTEMPTS = 5;
/** Resend wait after the 1st, 2nd, 3rd and 4th-or-later code sent to the same destination within an hour. */
export const OTP_RESEND_COOLDOWNS_SECONDS = [60, 120, 300, 900] as const;
export const OTP_LIMITS = {
  perUserPerHour: 10,
  perDestinationPerHour: 5,
  perIpPerHour: 30,
  perUserPerDay: 20,
  perDestinationPerDay: 10,
};
/** Email sign-in codes: as many as one person can ask for with the one-minute wait, so only many parallel sign-ins hit it. */
export const EMAIL_SIGN_IN_CODES_PER_HOUR = 60;
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
/** Challenges expire 5 minutes after their last send, so keep them past the 24 hour limit window. */
const PURGE_AFTER_MS = 2 * DAY_MS;
const SMS_BUDGET_LOG_INTERVAL_MS = 5 * 60_000;

/**
 * Per-user and per-destination limits count each group on its own, so confirming a new email or
 * phone many times can never block signing in. For SMS, the per-IP limit and the budget count every purpose.
 */
const SIGN_IN: readonly OtpPurpose[] = ['login', 'step_up'];
const CONTACT_CHANGE: readonly OtpPurpose[] = ['verify_phone', 'verify_email'];
export const OTP_LIMIT_GROUPS: Record<OtpPurpose, readonly OtpPurpose[]> = {
  login: SIGN_IN,
  step_up: SIGN_IN,
  verify_phone: CONTACT_CHANGE,
  verify_email: CONTACT_CHANGE,
};

/**
 * SMS costs money per code, so it is always limited. Email sign-in codes go to the account's own address and are not:
 * guessing is stopped by the tries per session and the account lockout. Confirming a new email address stays limited,
 * because that code goes to whatever address was typed in.
 */
export function otpSendsAreLimited(channel: OtpChannel, purpose: OtpPurpose): boolean {
  return channel === 'sms' || purpose === 'verify_email';
}

/** Cooldown that applies to the next resend, given how many codes went to this destination in the last hour. */
export function otpCooldownSeconds(sentInLastHour: number): number {
  const index = Math.min(Math.max(sentInLastHour, 1), OTP_RESEND_COOLDOWNS_SECONDS.length) - 1;
  return OTP_RESEND_COOLDOWNS_SECONDS[index]!;
}

export interface OtpSendInput {
  userId: string;
  firstName?: string;
  purpose: OtpPurpose;
  context?: MfaContext | null;
  channel: OtpChannel;
  destination: string;
  sessionId?: string | null;
}

export interface OtpSendResult {
  challengeId: string;
  resendAfterSeconds: number;
  expiresInSeconds: number;
}

export interface OtpVerifyInput {
  userId: string;
  purpose: OtpPurpose;
  channel: OtpChannel;
  sessionId?: string | null;
  /** When given, the code must have been sent to this destination (verify_phone). */
  destination?: string;
  code: string;
}

export type OtpVerifyResult = { ok: true } | { ok: false; reason: 'invalid' | 'expired' };

/** SMS and email one-time codes: HMAC'd with OTP_PEPPER, 5 minutes, 5 attempts, single use, rate limited. */
@Injectable()
export class OtpService {
  private readonly logger = new Logger(OtpService.name);
  private readonly pepper: string;
  private readonly smsMaxPerHour: number;
  private readonly limitsEnabled: boolean;
  private lastSmsBudgetLogAt = 0;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly notifications: NotificationsService,
    config: ConfigService<Env, true>,
  ) {
    this.pepper = config.get('OTP_PEPPER', { infer: true });
    this.smsMaxPerHour = config.get('OTP_SMS_MAX_PER_HOUR', { infer: true });
    this.limitsEnabled = config.get('OTP_LIMITS_ENABLED', { infer: true });
  }

  private get challenges() {
    return this.dataSource.getRepository(OtpChallengeEntity);
  }

  destinationHash(destination: string): string {
    return hmacHex(this.pepper, 'otp-destination', destination.trim().toLowerCase());
  }

  private codeHash(row: Pick<OtpChallengeEntity, 'id' | 'userId' | 'purpose' | 'channel'>, code: string): string {
    return hmacHex(this.pepper, 'otp-code', row.id, row.userId, row.purpose, row.channel, code);
  }

  async send(input: OtpSendInput): Promise<OtpSendResult> {
    const now = new Date();
    const ip = currentRequest()?.ip ?? null;
    const destinationHash = this.destinationHash(input.destination);
    const sessionId = input.sessionId ?? null;

    const existing = await this.challenges.findOne({
      where: { userId: input.userId, purpose: input.purpose, channel: input.channel, sessionId: sessionId ?? IsNull(), destinationHash, consumedAt: IsNull(), expiresAt: MoreThan(now) },
      order: { createdAt: 'DESC' },
    });
    const limited = otpSendsAreLimited(input.channel, input.purpose);
    // Unlimited sends keep the first, short wait instead of the growing one.
    const sentToDestination = limited ? await this.sentSince(now.getTime() - HOUR_MS, { userId: input.userId, destinationHash }) : 0;
    if (existing) {
      const wait = otpCooldownSeconds(sentToDestination) - Math.floor((now.getTime() - existing.lastSentAt.getTime()) / 1000);
      if (wait > 0) {
        throw new ApiException(429, 'otp_cooldown', `Wait ${wait} seconds before asking for another code`, {
          extra: { resendAfterSeconds: wait },
          headers: { 'Retry-After': String(wait) },
        });
      }
    }
    if (this.limitsEnabled && limited) {
      await this.enforceLimits(input.channel, input.purpose, input.userId, destinationHash, ip, now);
      if (input.channel === 'sms') await this.enforceSmsBudget(now);
    } else if (this.limitsEnabled && (await this.sentSince(now.getTime() - HOUR_MS, { userId: input.userId, channel: 'email' }, SIGN_IN)) >= EMAIL_SIGN_IN_CODES_PER_HOUR) {
      throw new ApiException(429, 'rate_limited', 'Too many codes requested, try again later', { headers: { 'Retry-After': '600' } });
    }

    const code = randomOtp();
    const reuse = existing && existing.attempts < existing.maxAttempts ? existing : null;
    const id = reuse?.id ?? newId();
    const hash = this.codeHash({ id, userId: input.userId, purpose: input.purpose, channel: input.channel }, code);
    if (reuse) {
      await this.challenges.update(
        { id },
        { codeHash: hash, sentCount: reuse.sentCount + 1, lastSentAt: now, expiresAt: new Date(now.getTime() + OTP_TTL_SECONDS * 1000), ip },
      );
    } else {
      await this.challenges.insert({
        id,
        userId: input.userId,
        sessionId,
        purpose: input.purpose,
        context: input.context ?? null,
        channel: input.channel,
        destinationHash,
        codeHash: hash,
        ip,
        attempts: 0,
        maxAttempts: OTP_MAX_ATTEMPTS,
        sentCount: 1,
        lastSentAt: now,
        expiresAt: new Date(now.getTime() + OTP_TTL_SECONDS * 1000),
        consumedAt: null,
        createdAt: now,
      });
    }

    const result = await this.notifications.send({
      channel: input.channel,
      to: input.destination,
      template: 'otp',
      userId: input.userId,
      data: { code, purpose: input.purpose, minutes: OTP_TTL_SECONDS / 60, ...(input.firstName ? { firstName: input.firstName } : {}) },
    });
    // With the Redis queue the result is 'pending' (the message is stored and queued), so a delivery failure that comes
    // later is never a request error; only a refusal known at once, or a failed attempt without the queue, lands here.
    if (result.status === 'failed') {
      await this.challenges.update({ id }, { consumedAt: now });
      if (result.error === 'feature_disabled') throw new FeatureDisabledException(`notifications.${input.channel}`);
      if (result.error === 'country_not_allowed') {
        throw new ApiException(400, 'mfa_method_unavailable', 'SMS codes cannot be sent to this phone number');
      }
      throw new ApiException(503, 'otp_delivery_failed', 'We could not send the code. Try another method.');
    }
    this.purgeExpired(now).catch(() => undefined);
    return { challengeId: id, resendAfterSeconds: otpCooldownSeconds(limited ? sentToDestination + 1 : 1), expiresInSeconds: OTP_TTL_SECONDS };
  }

  /** Counts the attempt before comparing, so parallel guesses cannot outrun the limit; the code works once. */
  async verify(input: OtpVerifyInput): Promise<OtpVerifyResult> {
    const now = new Date();
    const row = await this.challenges.findOne({
      where: { userId: input.userId, purpose: input.purpose, channel: input.channel, sessionId: input.sessionId ?? IsNull(), consumedAt: IsNull() },
      order: { createdAt: 'DESC' },
    });
    const wrong = !row || row.expiresAt <= now || (input.destination !== undefined && !safeEqual(row.destinationHash, this.destinationHash(input.destination)));
    const candidate = row ? this.codeHash(row, input.code) : hmacHex(this.pepper, 'otp-dummy', input.code);
    const stored = row?.codeHash ?? hmacHex(this.pepper, 'otp-dummy', 'none');
    const matches = safeEqual(candidate, stored);
    if (!row) return { ok: false, reason: 'invalid' };
    if (row.expiresAt <= now) return { ok: false, reason: 'expired' };
    if (wrong) return { ok: false, reason: 'invalid' };

    const counted = await this.challenges
      .createQueryBuilder()
      .update()
      .set({ attempts: () => 'attempts + 1' })
      .where('id = :id AND consumed_at IS NULL AND attempts < max_attempts', { id: row.id })
      .updateEntity(false)
      .execute();
    if (counted.affected !== 1 || !matches) return { ok: false, reason: 'invalid' };

    const consumed = await this.challenges
      .createQueryBuilder()
      .update()
      .set({ consumedAt: now })
      .where('id = :id AND consumed_at IS NULL', { id: row.id })
      .updateEntity(false)
      .execute();
    return consumed.affected === 1 ? { ok: true } : { ok: false, reason: 'invalid' };
  }

  /** Counts only codes of the same channel, so email codes never use up the SMS allowance. */
  private async enforceLimits(channel: OtpChannel, purpose: OtpPurpose, userId: string, destinationHash: string, ip: string | null, now: Date): Promise<void> {
    const hourAgo = now.getTime() - HOUR_MS;
    const dayAgo = now.getTime() - DAY_MS;
    const group = OTP_LIMIT_GROUPS[purpose];
    const ipGroup = channel === 'sms' ? undefined : group;
    const hourly =
      (await this.sentSince(hourAgo, { userId, channel }, group)) >= OTP_LIMITS.perUserPerHour ||
      (await this.sentSince(hourAgo, { destinationHash, channel }, group)) >= OTP_LIMITS.perDestinationPerHour ||
      (ip !== null && (await this.sentSince(hourAgo, { ip, channel }, ipGroup)) >= OTP_LIMITS.perIpPerHour);
    if (hourly) {
      throw new ApiException(429, 'rate_limited', 'Too many codes requested, try again later', { headers: { 'Retry-After': '600' } });
    }
    const daily =
      (await this.sentSince(dayAgo, { userId, channel }, group)) >= OTP_LIMITS.perUserPerDay ||
      (await this.sentSince(dayAgo, { destinationHash, channel }, group)) >= OTP_LIMITS.perDestinationPerDay;
    if (daily) {
      throw new ApiException(429, 'rate_limited', 'Too many codes requested today, try again later', { headers: { 'Retry-After': '3600' } });
    }
  }

  /** Stops all SMS once the hourly budget for the whole service is used up; email is not affected. */
  private async enforceSmsBudget(now: Date): Promise<void> {
    const sent = await this.sentSince(now.getTime() - HOUR_MS, { channel: 'sms' });
    if (sent < this.smsMaxPerHour) return;
    if (now.getTime() - this.lastSmsBudgetLogAt >= SMS_BUDGET_LOG_INTERVAL_MS) {
      this.lastSmsBudgetLogAt = now.getTime();
      this.logger.error(`SMS budget reached: ${sent} codes sent in the last hour (limit ${this.smsMaxPerHour}); blocking SMS codes`);
    }
    throw new ApiException(503, 'otp_delivery_failed', 'We could not send the code right now. Try another method.');
  }

  /** Sum of sentCount over challenges last sent since the given time, matching every given column and, if given, one of the purposes. */
  private async sentSince(
    sinceMs: number,
    match: Partial<Record<'userId' | 'destinationHash' | 'ip' | 'channel', string>>,
    purposes?: readonly OtpPurpose[],
  ): Promise<number> {
    const query = this.challenges
      .createQueryBuilder('c')
      .select('COALESCE(SUM(c.sentCount), 0)', 'total')
      .where('c.lastSentAt >= :since', { since: new Date(sinceMs) });
    for (const [column, value] of Object.entries(match)) query.andWhere(`c.${column} = :${column}`, { [column]: value });
    if (purposes) query.andWhere('c.purpose IN (:...purposes)', { purposes: [...purposes] });
    const raw = await query.getRawOne<{ total: string | number }>();
    return Number(raw?.total ?? 0);
  }

  private async purgeExpired(now: Date): Promise<void> {
    await this.challenges.delete({ expiresAt: LessThan(new Date(now.getTime() - PURGE_AFTER_MS)) });
  }
}
