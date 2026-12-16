import { applyDecorators, CanActivate, ExecutionContext, Injectable, SetMetadata, UseGuards } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AuthenticationResponseJSON } from '@simplewebauthn/server';
import { Reflector } from '@nestjs/core';
import { JwtSigner, JwtVerifier } from '@nestjs/authentication';
import { ApiForbiddenResponse, ApiHeader } from '@nestjs/swagger';
import { AuditService } from '../audit/audit.service.js';
import { deriveKey, safeEqual } from '../common/crypto/secrets.js';
import { ApiException } from '../common/http/api-exception.js';
import { errorResponseSchema } from '../common/http/error-response.js';
import type { Env } from '../config/env.js';
import { SettingsService } from '../settings/settings.service.js';
import type { MfaMethodType } from '../settings/settings.schemas.js';
import type { AuthUser } from './auth-user.js';
import { ApprovalsService } from './approvals.service.js';
import { MfaChallengeService } from './mfa-challenge.service.js';
import { MfaMethodsService, offeredMethods } from './mfa-methods.service.js';
import { StepUpPort } from './identity-ports.js';
import { FeatureDisabledException } from '../settings/feature.js';
import { parseStepUpAction } from './step-up-actions.js';
import { cleanSummary } from './step-up-summary.js';

export const STEP_UP_HEADER = 'x-step-up';
export const STEP_UP_TTL_SECONDS = 300;
export type StepUpContext = 'sensitive';

export interface StepUpOptions {
  /** Ask for a step-up even when the policy does not require one, as long as the user has a method (disabling MFA). */
  force?: boolean;
  /** A real check even for someone with nothing to verify with: they get "set up a verification method first" instead of a pass. */
  strict?: boolean;
  /** First enrollment: passes for a user who has nothing to verify with, not even a verified email. */
  bootstrap?: boolean;
}

const STEP_UP_METADATA = 'identity:step-up';
const TOKEN_TYPE = 'step-up+jwt';

@Injectable()
export class StepUpService extends StepUpPort {
  private readonly signer: JwtSigner;
  private readonly verifier: JwtVerifier;

  constructor(
    config: ConfigService<Env, true>,
    private readonly settings: SettingsService,
    private readonly methods: MfaMethodsService,
    private readonly challenge: MfaChallengeService,
    private readonly audit: AuditService,
    private readonly approvals: ApprovalsService,
  ) {
    super();
    const key = deriveKey(config.get('JWT_ACCESS_SECRET', { infer: true }), 'step-up');
    const rules = { key, alg: 'HS256' as const, issuer: config.get('JWT_ISSUER', { infer: true }), audience: config.get('JWT_AUDIENCE', { infer: true }), type: TOKEN_TYPE };
    this.signer = new JwtSigner({ ...rules, ttl: `${STEP_UP_TTL_SECONDS}s` });
    this.verifier = new JwtVerifier({ ...rules, algorithms: ['HS256'] });
  }

  async start(user: AuthUser, context: StepUpContext, action?: unknown) {
    const policy = (await this.settings.mfaPolicy()).contexts[context];
    const requester = await this.approvals.requesterOf(user);
    const resolved = await this.methods.resolve(user.id, context, { approve: requester });
    if (!resolved.hasEnrolledMethod && (!policy.required || resolved.methods.length === 0)) return { stepUpToken: null };
    if (resolved.methods.length === 0) throw this.unavailable(context, resolved.droppedByFeature);
    const mfaToken = await this.challenge.createSession({
      userId: user.id,
      kind: 'step_up',
      context,
      ...(requester ? { device: { ip: requester.ip, userAgent: requester.userAgent, deviceIdHash: requester.deviceIdHash } } : {}),
    });
    await this.audit.record({ action: 'auth:step-up-start', outcome: 'success', actorId: user.id, resourceType: 'users', resourceId: user.id, details: { context, action: parseStepUpAction(action) ?? 'unknown' } });
    return { mfaToken, methods: offeredMethods(resolved.methods) };
  }

  async verify(user: AuthUser, mfaToken: string, method: MfaMethodType, code: string) {
    const checked = await this.challenge.verifyFactor(mfaToken, method, code, 'step_up', user.id, user.sessionId ?? null);
    return this.grant(user, checked.session, checked.method);
  }

  /** A passkey the device verified counts as a step-up, like a code does. */
  async verifyPasskey(user: AuthUser, mfaToken: string, response: AuthenticationResponseJSON) {
    const { session } = await this.challenge.verifyPasskey(mfaToken, response, 'step_up', user.id);
    return this.grant(user, session, 'passkey');
  }

  private async grant(user: AuthUser, session: { context: string | null }, method: MfaMethodType) {
    const context = (session.context ?? 'sensitive') as StepUpContext;
    const stepUpToken = this.signer.sign({ sub: user.id, ctx: context, sid: user.sessionId ?? '' });
    await this.audit.record({ action: 'auth:step-up', outcome: 'success', actorId: user.id, resourceType: 'users', resourceId: user.id, details: { context, method } });
    return { stepUpToken, expiresInSeconds: STEP_UP_TTL_SECONDS };
  }

  /** Sends the request to the user's other devices; the answer is the number to show. */
  async startApproval(user: AuthUser, mfaToken: string, action?: unknown, summary?: string) {
    const requester = await this.approvals.requesterOf(user);
    if (!requester) throw new ApiException(409, 'session_unknown', 'This sign-in has no session to keep. Sign in again.');
    return this.challenge.startApproval(mfaToken, 'step_up', { ...requester, action: parseStepUpAction(action), summary: user.clientId ? cleanSummary(summary) : null }, user.id);
  }

  /** The status of the request; once approved it ends the check and returns the step-up token like `verify` does. */
  async pollApproval(user: AuthUser, mfaToken: string) {
    const poll = await this.challenge.pollApproval(mfaToken, 'step_up', user.id);
    if (poll.status !== 'approved') return { ...poll };
    const { session } = await this.challenge.completeApproval(mfaToken, 'step_up', user.id);
    return { status: 'approved' as const, ...(await this.grant(user, session, 'approve')) };
  }

  async isValid(user: AuthUser, token: string | undefined, context: StepUpContext): Promise<boolean> {
    if (!token || token.length > 2048) return false;
    try {
      const claims = await this.verifier.verify(token);
      return (
        claims.sub === user.id &&
        claims.ctx === context &&
        typeof claims.sid === 'string' &&
        safeEqual(claims.sid, user.sessionId ?? '')
      );
    } catch {
      return false;
    }
  }

  /** Passes when the policy needs nothing, or the caller holds a valid step-up token for the context. */
  async assert(user: AuthUser, token: string | undefined, context: StepUpContext, options: StepUpOptions = {}): Promise<void> {
    // An app with the `api` scope can ask the person to confirm something of its own, but never do the core's sensitive
    // actions: a confirmation given for "Send 100" must not be usable to change an email address or delete a user.
    if (user.clientId) throw new ApiException(403, 'app_session_not_allowed', 'Do this in the dashboard: an app cannot do it for you');
    const policy = (await this.settings.mfaPolicy()).contexts[context];
    if (!policy.required && !options.force) return;
    if (await this.isValid(user, token, context)) return;
    const resolved = await this.methods.resolve(user.id, context);
    if (options.strict && resolved.methods.length === 0) throw this.unavailable(context, resolved.droppedByFeature);
    if (!options.strict && !resolved.hasEnrolledMethod && (!policy.required || (options.bootstrap && resolved.methods.length === 0))) return;
    if (resolved.methods.length === 0) throw this.unavailable(context, resolved.droppedByFeature);
    throw new ApiException(403, 'step_up_required', 'A recent verification is required for this action', { extra: { context } });
  }

  private unavailable(context: StepUpContext, droppedByFeature: boolean): ApiException {
    if (droppedByFeature) {
      return new FeatureDisabledException('mfa', { message: 'Verification is temporarily unavailable. Try again later.' });
    }
    return new ApiException(403, 'mfa_method_unavailable', 'Set up a verification method (authenticator app, SMS or email) to continue', { extra: { context } });
  }
}

@Injectable()
export class StepUpGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly stepUp: StepUpService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const meta = this.reflector.get<{ context: StepUpContext; options: StepUpOptions }>(STEP_UP_METADATA, context.getHandler());
    if (!meta) return true;
    const request = context.switchToHttp().getRequest<{ user?: AuthUser | null; headers: Record<string, string | string[] | undefined> }>();
    if (!request.user) return true;
    const header = request.headers[STEP_UP_HEADER];
    await this.stepUp.assert(request.user, Array.isArray(header) ? header[0] : header, meta.context, meta.options);
    return true;
  }
}

/** The route needs a recent second-factor check for the context: send the token from POST /auth/step-up/verify in `X-Step-Up`. */
export const RequireStepUp = (context: StepUpContext, options: StepUpOptions = {}) =>
  applyDecorators(
    SetMetadata(STEP_UP_METADATA, { context, options }),
    UseGuards(StepUpGuard),
    ApiHeader({ name: 'X-Step-Up', required: false, description: `Step-up token for the \`${context}\` context` }),
    ApiForbiddenResponse({ description: '`step_up_required` without a valid X-Step-Up token', standardSchema: errorResponseSchema }),
  );
