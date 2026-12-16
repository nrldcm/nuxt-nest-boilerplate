import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  AUTHENTICATION_MODULE_OPTIONS,
  AuthenticationEvents,
  AuthenticationStorage,
  TokenService,
  type MfaService,
} from '@nestjs/authentication';
import { randomToken } from '../common/crypto/secrets.js';
import { DEVICE_CLAIM, ISSUED_AT_MS_CLAIM, MFA_METHOD_CLAIM, SESSION_ID_CLAIM } from './jwt-auth.provider.js';
import { SessionsService } from './sessions/sessions.service.js';

export interface IssueSessionInput {
  userId: string;
  firstFactor: string;
  /** The second factor that was verified, when there was one. */
  mfaMethod?: string | undefined;
  deviceIdHash?: string | null | undefined;
  ip?: string | null | undefined;
  userAgent?: string | null | undefined;
  /** Extra claims every token of the family carries, such as the `client_id` and `scope` of a single sign-on app. */
  claims?: Record<string, unknown> | undefined;
  /** The single sign-on app the session is issued to, shown in the list of sessions. */
  clientId?: string | undefined;
  /** `amr` to record instead of the one derived from `firstFactor`, for a sign-in carried over from another session. */
  amr?: string[] | undefined;
}

export const AMR: Record<string, string> = { password: 'pwd', google: 'sso', facebook: 'sso', passkey: 'hwk' };

/**
 * Issues the access and refresh tokens once every factor has been checked. The library's own
 * TokenService.issue() insists on a TOTP code from users with an authenticator, so this one runs
 * with the library's MFA check off: the login pipeline has already verified the factor itself
 * (SMS, email, TOTP or backup code) and records it in the `mfa_via` claim, which JwtAuthProvider
 * reads like an `amr` entry.
 */
@Injectable()
export class SessionIssuer {
  private readonly tokens: TokenService;

  constructor(
    private readonly storage: AuthenticationStorage,
    @Inject(AUTHENTICATION_MODULE_OPTIONS) options: ConstructorParameters<typeof TokenService>[1],
    events: AuthenticationEvents,
    private readonly sessions: SessionsService,
  ) {
    const factorAlreadyChecked = { isEnrolled: async () => false } as unknown as MfaService;
    this.tokens = new TokenService(storage, options, events, factorAlreadyChecked);
  }

  async issue(input: IssueSessionInput) {
    return (await this.issueSession(input)).tokens;
  }

  /** Like `issue()`, and also returns the id of the session that was opened (the `sid` claim). */
  async issueSession(input: IssueSessionInput) {
    const sessionId = randomToken(12);
    const issued = await this.tokens.issue(input.userId, {
      method: input.firstFactor,
      claims: {
        ...input.claims,
        amr: input.amr ?? [AMR[input.firstFactor] ?? 'pwd'],
        [ISSUED_AT_MS_CLAIM]: Date.now(),
        [SESSION_ID_CLAIM]: sessionId,
        ...(input.deviceIdHash ? { [DEVICE_CLAIM]: input.deviceIdHash } : {}),
        ...(input.mfaMethod ? { [MFA_METHOD_CLAIM]: input.mfaMethod } : {}),
      },
    });
    const family = await this.storage.refreshTokens.getRefreshToken(createHash('sha256').update(issued.refreshToken).digest('base64url'));
    if (!family) throw new Error('The refresh token that was just issued is missing');
    await this.sessions.open({
      id: sessionId,
      familyId: family.familyId,
      userId: input.userId,
      deviceIdHash: input.deviceIdHash ?? null,
      ip: input.ip ?? null,
      userAgent: input.userAgent ?? null,
      authMethod: input.firstFactor,
      mfaMethod: input.mfaMethod ?? null,
      clientId: input.clientId ?? null,
      expiresAt: family.expiresAt,
    });
    return { sessionId, tokens: { tokenType: 'Bearer' as const, ...issued } };
  }
}
