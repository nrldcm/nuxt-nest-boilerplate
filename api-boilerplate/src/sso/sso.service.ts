import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { JwtVerifier, type JwtClaims } from '@nestjs/authentication';
import { LessThan, type DataSource } from 'typeorm';
import { AuditService } from '../audit/audit.service.js';
import type { AuthUser } from '../auth/auth-user.js';
import { AuthUserLoader } from '../auth/auth-user.loader.js';
import { AuthService } from '../auth/auth.service.js';
import { deviceInfo } from '../auth/device-info.js';
import { UserSessionEntity } from '../auth/entities/user-session.entity.js';
import { pkceChallenge } from '../auth/oauth/oauth-crypto.js';
import { AMR, SessionIssuer } from '../auth/session-issuer.js';
import { SessionsService } from '../auth/sessions/sessions.service.js';
import { ISSUED_AT_MS_CLAIM, SESSION_ID_CLAIM } from '../auth/token-claims.js';
import { randomToken, safeEqual, sha256Hex } from '../common/crypto/secrets.js';
import { env } from '../config/env.js';
import { newId } from '../database/columns.js';
import { UserEntity } from '../users/entities/user.entity.js';
import { SsoAuthorizationCodeEntity, type SsoClientEntity } from './entities/sso.entities.js';
import { SsoClientsService } from './sso-clients.service.js';
import { SsoKeys } from './sso-keys.js';
import { accessTokenHash, CLIENT_ID_CLAIM, hasScope, OAuthError, parseScope, SCOPE_CLAIM, SSO_SCOPES } from './sso-protocol.js';
import type { AuthorizeRequest, EndSessionRequest, RevokeRequest, TokenRequest } from './sso.schemas.js';

/** RFC 7636 §4.1: 43-128 unreserved characters. A challenge is the base64url SHA-256 of one: 43 characters. */
const CODE_VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;
const CODE_CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
const CODE_RETENTION_MS = 24 * 3_600_000;


export interface CheckedRequest {
  client: SsoClientEntity;
  scope: string[];
  prompt: string[];
}

export interface SsoTokenResponse {
  access_token: string;
  token_type: 'Bearer';
  expires_in: number;
  refresh_token?: string;
  id_token?: string;
  scope: string;
}

function withParams(uri: string, params: Record<string, string | undefined>): string {
  const url = new URL(uri);
  for (const [key, value] of Object.entries(params)) if (value !== undefined) url.searchParams.set(key, value);
  return url.toString();
}

/**
 * OpenID Connect provider: authorization code flow with PKCE (S256 only), refresh tokens bound to their client,
 * ES256 ID tokens, userinfo, revocation and RP-initiated logout. The browser-facing endpoints live in the BFF, which
 * calls these methods; every token an app gets belongs to an ordinary session, so sign-out everywhere, password
 * changes, suspension and session revocation end it too.
 */
@Injectable()
export class SsoService {
  private verifier: JwtVerifier | undefined;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly clients: SsoClientsService,
    private readonly keys: SsoKeys,
    private readonly issuer: SessionIssuer,
    private readonly auth: AuthService,
    private readonly sessions: SessionsService,
    private readonly loader: AuthUserLoader,
    private readonly audit: AuditService,
  ) {}

  /** Verifies access tokens with the same rules as the API's bearer authentication. */
  private get accessTokens(): JwtVerifier {
    const config = env();
    this.verifier ??= new JwtVerifier({
      key: config.JWT_ACCESS_SECRET,
      algorithms: ['HS256'],
      issuer: config.JWT_ISSUER,
      audience: config.JWT_AUDIENCE,
      type: 'at+jwt',
    });
    return this.verifier;
  }

  private get codes() {
    return this.dataSource.getRepository(SsoAuthorizationCodeEntity);
  }

  private assertConfigured(): void {
    if (!this.keys.configured) throw new NotFoundException('Single sign-on is not configured');
  }

  metadata() {
    this.assertConfigured();
    const issuer = this.keys.issuerUrl;
    return {
      issuer,
      authorization_endpoint: `${issuer}/oauth2/authorize`,
      token_endpoint: `${issuer}/oauth2/token`,
      userinfo_endpoint: `${issuer}/oauth2/userinfo`,
      jwks_uri: `${issuer}/oauth2/jwks`,
      revocation_endpoint: `${issuer}/oauth2/revoke`,
      end_session_endpoint: `${issuer}/oauth2/logout`,
      scopes_supported: [...SSO_SCOPES],
      response_types_supported: ['code'],
      response_modes_supported: ['query'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      subject_types_supported: ['public'],
      id_token_signing_alg_values_supported: ['ES256'],
      token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post', 'none'],
      revocation_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post', 'none'],
      code_challenge_methods_supported: ['S256'],
      prompt_values_supported: ['none', 'login'],
      claims_supported: ['sub', 'iss', 'aud', 'exp', 'iat', 'auth_time', 'nonce', 'amr', 'sid', 'at_hash', 'email', 'email_verified', 'name', 'given_name', 'family_name', 'roles'],
      authorization_response_iss_parameter_supported: true,
    };
  }

  jwks() {
    this.assertConfigured();
    return this.keys.jwks();
  }

  // --- Authorization endpoint ---

  /**
   * Validates an authorization request. An unknown or disabled client, or a redirect_uri that is not registered
   * exactly, is answered on this server and never redirected (no open redirect); any other problem may be sent back
   * to the client's redirect_uri (`redirect: true`).
   */
  async check(request: AuthorizeRequest): Promise<CheckedRequest> {
    this.assertConfigured();
    const client = await this.clients.findActive(request.clientId);
    if (!client) throw new OAuthError('invalid_request', 'Unknown or disabled app (client_id)');
    if (!client.redirectUris.includes(request.redirectUri)) {
      throw new OAuthError('invalid_redirect_uri', 'redirect_uri is not registered for this app');
    }
    const redirect = { redirect: true };
    if (request.responseType !== 'code') throw new OAuthError('unsupported_response_type', 'Only response_type=code is supported', redirect);
    if (request.codeChallengeMethod !== 'S256' || !request.codeChallenge || !CODE_CHALLENGE.test(request.codeChallenge)) {
      throw new OAuthError('invalid_request', 'PKCE is required: code_challenge with code_challenge_method=S256', redirect);
    }
    const scope = parseScope(request.scope);
    if (!scope.includes('openid')) throw new OAuthError('invalid_scope', 'The openid scope is required', redirect);
    const refused = scope.filter((s) => !client.allowedScopes.includes(s));
    if (refused.length > 0) throw new OAuthError('invalid_scope', `This app may not request: ${refused.join(' ')}`, redirect);
    const prompt = parseScope(request.prompt);
    if (prompt.includes('none') && prompt.length > 1) throw new OAuthError('invalid_request', 'prompt=none cannot be combined', redirect);
    return { client, scope, prompt };
  }

  async checkForDisplay(request: AuthorizeRequest) {
    const { client, scope } = await this.check(request);
    return { clientName: client.name, scope: scope.join(' ') };
  }

  /** The signed-in user approves the request: makes the one-time code and returns where to send the browser. */
  async authorize(actor: AuthUser, request: AuthorizeRequest): Promise<{ redirectTo: string }> {
    const { client, scope } = await this.check(request);
    if (actor.clientId || !actor.sessionId) {
      throw new OAuthError('access_denied', 'Only a sign-in on this server can authorize an app');
    }
    const session = await this.dataSource.getRepository(UserSessionEntity).findOneBy({ id: actor.sessionId, userId: actor.id });
    if (!session || session.endedAt) throw new OAuthError('login_required', 'Sign in again');
    if (request.maxAge !== undefined && Date.now() - session.createdAt.getTime() > request.maxAge * 1000) {
      throw new OAuthError('login_required', 'The sign-in is older than max_age');
    }

    const code = randomToken(32);
    const now = new Date();
    await this.codes.delete({ expiresAt: LessThan(new Date(now.getTime() - CODE_RETENTION_MS)) }).catch(() => undefined);
    await this.codes.insert({
      id: newId(),
      codeHash: sha256Hex(code),
      clientId: client.clientId,
      userId: actor.id,
      sessionId: session.id,
      redirectUri: request.redirectUri,
      codeChallenge: request.codeChallenge!,
      nonce: request.nonce ?? null,
      scope: scope.join(' '),
      authTime: session.createdAt,
      authMethod: session.authMethod,
      mfaMethod: session.mfaMethod,
      expiresAt: new Date(now.getTime() + env().SSO_CODE_TTL_SECONDS * 1000),
      usedAt: null,
      issuedSessionId: null,
      createdAt: now,
    });
    await this.audit.record({
      action: 'sso:authorize',
      outcome: 'success',
      actorId: actor.id,
      resourceType: 'sso-clients',
      resourceId: client.id,
      details: { clientId: client.clientId, scope: scope.join(' ') },
    });
    return { redirectTo: withParams(request.redirectUri, { code, state: request.state, iss: this.keys.issuerUrl }) };
  }

  // --- Token endpoint ---

  async token(request: TokenRequest): Promise<SsoTokenResponse> {
    this.assertConfigured();
    if (request.grantType !== 'authorization_code' && request.grantType !== 'refresh_token') {
      throw new OAuthError('unsupported_grant_type', 'Supported grants: authorization_code, refresh_token');
    }
    const client = await this.clients.authenticate(request.clientId, request.clientSecret);
    if (!client) {
      await this.audit.record({ action: 'sso:token', outcome: 'denied', details: { clientId: request.clientId ?? null, reason: 'invalid-client' } });
      throw new OAuthError('invalid_client', 'Client authentication failed');
    }
    return request.grantType === 'authorization_code' ? this.exchangeCode(client, request) : this.refresh(client, request);
  }

  private async exchangeCode(client: SsoClientEntity, request: TokenRequest): Promise<SsoTokenResponse> {
    if (!request.code || !request.redirectUri || !request.codeVerifier) {
      throw new OAuthError('invalid_request', 'code, redirect_uri and code_verifier are required');
    }
    const row = await this.claimCode(client, request.code);
    const refuse = async (reason: string): Promise<never> => {
      await this.audit.record({ action: 'sso:token', outcome: 'denied', actorId: row.userId, resourceType: 'sso-clients', resourceId: client.id, details: { clientId: client.clientId, reason } });
      throw new OAuthError('invalid_grant', 'The authorization code is invalid, expired or was already used');
    };
    if (row.clientId !== client.clientId) return refuse('client-mismatch');
    if (row.redirectUri !== request.redirectUri) return refuse('redirect-uri-mismatch');
    if (!CODE_VERIFIER.test(request.codeVerifier) || !safeEqual(pkceChallenge(request.codeVerifier), row.codeChallenge)) {
      return refuse('pkce-mismatch');
    }
    const loaded = await this.loader.load(row.userId);
    if (!loaded || loaded.user.status !== 'active') return refuse('user-inactive');
    if (row.sessionId && (await this.sessions.isEnded(row.sessionId, row.userId))) return refuse('session-ended');

    const device = deviceInfo(undefined);
    const amr = [AMR[row.authMethod] ?? 'pwd'];
    const { sessionId, tokens } = await this.issuer.issueSession({
      userId: row.userId,
      firstFactor: 'sso',
      amr,
      clientId: client.clientId,
      mfaMethod: row.mfaMethod ?? undefined,
      ip: device.ip,
      userAgent: device.userAgent,
      claims: { [CLIENT_ID_CLAIM]: client.clientId, [SCOPE_CLAIM]: row.scope },
    });
    await this.codes.update({ id: row.id }, { issuedSessionId: sessionId });
    await this.audit.record({
      action: 'sso:token',
      outcome: 'success',
      actorId: row.userId,
      resourceType: 'sso-clients',
      resourceId: client.id,
      details: { clientId: client.clientId, grant: 'authorization_code', scope: row.scope, sessionId },
    });

    const scope = parseScope(row.scope);
    return this.tokenResponse(client, scope, tokens, {
      sub: row.userId,
      sid: sessionId,
      authTime: row.authTime,
      nonce: row.nonce,
      amr: row.mfaMethod ? [...amr, 'mfa'] : amr,
    });
  }

  /**
   * Spends a code with one conditional UPDATE, so a replay or a race can use it once. A second use of a code that was
   * already exchanged ends the session it produced (RFC 6749 §4.1.2): someone else holds the code.
   */
  private async claimCode(client: SsoClientEntity, code: string): Promise<SsoAuthorizationCodeEntity> {
    const hash = sha256Hex(code);
    const now = new Date();
    const claimed = await this.codes
      .createQueryBuilder()
      .update()
      .set({ usedAt: now })
      .where('code_hash = :hash', { hash })
      .andWhere('used_at IS NULL')
      .andWhere('expires_at > :now', { now })
      .updateEntity(false)
      .execute();
    const row = await this.codes.findOneBy({ codeHash: hash });
    if (claimed.affected === 1 && row) return row;

    if (row?.usedAt && row.issuedSessionId) {
      await this.sessions.terminateOne(row.userId, row.issuedSessionId, 'refresh_reuse');
      await this.audit.record({
        action: 'sso:code-replay',
        outcome: 'denied',
        actorId: row.userId,
        resourceType: 'sso-clients',
        resourceId: client.id,
        details: { clientId: client.clientId, endedSessionId: row.issuedSessionId },
      });
    } else {
      await this.audit.record({ action: 'sso:token', outcome: 'denied', resourceType: 'sso-clients', resourceId: client.id, details: { clientId: client.clientId, reason: 'invalid-code' } });
    }
    throw new OAuthError('invalid_grant', 'The authorization code is invalid, expired or was already used');
  }

  private async refresh(client: SsoClientEntity, request: TokenRequest): Promise<SsoTokenResponse> {
    if (!request.refreshToken) throw new OAuthError('invalid_request', 'refresh_token is required');
    const record = await this.sessions.recordOf(request.refreshToken);
    const claims = record?.claims ?? {};
    // A refresh token works only for the app it was issued to, and only if that app was granted offline_access.
    if (!record || claims[CLIENT_ID_CLAIM] !== client.clientId || !hasScope(claims, 'offline_access')) {
      await this.audit.record({ action: 'sso:token', outcome: 'denied', resourceType: 'sso-clients', resourceId: client.id, details: { clientId: client.clientId, grant: 'refresh_token', reason: 'not-this-client' } });
      throw new OAuthError('invalid_grant', 'The refresh token is invalid or expired');
    }
    const granted = parseScope(typeof claims[SCOPE_CLAIM] === 'string' ? claims[SCOPE_CLAIM] : '');
    if (granted.some((item) => !(client.allowedScopes as readonly string[]).includes(item))) throw new OAuthError('invalid_grant', 'The app lost a scope; sign in again');
    let tokens: Awaited<ReturnType<AuthService['refresh']>>;
    try {
      tokens = await this.auth.refresh(request.refreshToken);
    } catch {
      throw new OAuthError('invalid_grant', 'The refresh token is invalid or expired');
    }
    const scope = granted;
    const sid = typeof claims[SESSION_ID_CLAIM] === 'string' ? claims[SESSION_ID_CLAIM] : undefined;
    return this.tokenResponse(client, scope, tokens, { sub: record.userId, sid, authTime: null, nonce: null, amr: null });
  }

  private async tokenResponse(
    client: SsoClientEntity,
    scope: string[],
    tokens: { accessToken: string; refreshToken: string; expiresIn: number },
    idToken: { sub: string; sid: string | undefined; authTime: Date | null; nonce: string | null; amr: string[] | null },
  ): Promise<SsoTokenResponse> {
    const response: SsoTokenResponse = {
      access_token: tokens.accessToken,
      token_type: 'Bearer',
      expires_in: tokens.expiresIn,
      scope: scope.join(' '),
    };
    if (scope.includes('offline_access')) response.refresh_token = tokens.refreshToken;
    if (scope.includes('openid')) {
      response.id_token = this.keys.signIdToken(client.clientId, {
        sub: idToken.sub,
        azp: client.clientId,
        at_hash: accessTokenHash(tokens.accessToken),
        ...(idToken.sid ? { sid: idToken.sid } : {}),
        ...(idToken.authTime ? { auth_time: Math.floor(idToken.authTime.getTime() / 1000) } : {}),
        ...(idToken.nonce ? { nonce: idToken.nonce } : {}),
        ...(idToken.amr ? { amr: idToken.amr } : {}),
        ...(await this.profileClaims(idToken.sub, scope)),
      });
    }
    return response;
  }

  /** The claims the granted scopes release, read fresh so a renamed user or a changed role shows at once. */
  private async profileClaims(userId: string, scope: readonly string[]): Promise<Record<string, unknown>> {
    const claims: Record<string, unknown> = {};
    const wantsProfile = scope.includes('profile');
    const wantsEmail = scope.includes('email');
    const wantsRoles = scope.includes('roles');
    if (!wantsProfile && !wantsEmail && !wantsRoles) return claims;
    const user = await this.dataSource.getRepository(UserEntity).findOne({ where: { id: userId }, relations: { roles: wantsRoles } });
    if (!user) return claims;
    if (wantsProfile) {
      claims.name = `${user.firstName} ${user.lastName}`.trim();
      claims.given_name = user.firstName;
      claims.family_name = user.lastName;
    }
    if (wantsEmail) {
      claims.email = user.email;
      claims.email_verified = user.emailVerifiedAt !== null;
    }
    if (wantsRoles) claims.roles = (user.roles ?? []).map((role) => role.name).sort();
    return claims;
  }

  // --- Userinfo, revocation, logout ---

  /** Verifies an access token issued to an app with the openid scope, and returns the claims it may see. */
  async userinfo(accessToken: string): Promise<Record<string, unknown>> {
    this.assertConfigured();
    const claims = await this.verifyAppToken(accessToken);
    if (!claims || !hasScope(claims, 'openid')) throw new OAuthError('invalid_token', 'The access token is invalid or expired');
    const scope = parseScope(claims[SCOPE_CLAIM] as string);
    return { sub: claims.sub, ...(await this.profileClaims(claims.sub!, scope)) };
  }

  /** RFC 7009: always succeeds once the client is authenticated, whether or not the token was valid. */
  async revoke(request: RevokeRequest): Promise<void> {
    this.assertConfigured();
    const client = await this.clients.authenticate(request.clientId, request.clientSecret);
    if (!client) throw new OAuthError('invalid_client', 'Client authentication failed');

    const record = await this.sessions.recordOf(request.token);
    if (record) {
      if (record.claims?.[CLIENT_ID_CLAIM] === client.clientId) await this.auth.logout(request.token);
      return;
    }
    const claims = await this.verifyAppToken(request.token);
    const sid = claims?.[SESSION_ID_CLAIM];
    if (claims && claims[CLIENT_ID_CLAIM] === client.clientId && typeof sid === 'string') {
      await this.sessions.terminateOne(claims.sub!, sid, 'logout');
    }
  }

  /**
   * RP-initiated logout. The BFF ends its own sign-in; this ends the app's session named by `id_token_hint` and says
   * where to send the browser: only to a post_logout_redirect_uri registered for that app, otherwise nowhere.
   */
  async endSession(request: EndSessionRequest): Promise<{ redirectTo: string | null }> {
    this.assertConfigured();
    const hint = request.idTokenHint ? await this.keys.verifyIdTokenHint(request.idTokenHint) : null;
    const hintClient = typeof hint?.aud === 'string' ? hint.aud : undefined;
    if (request.clientId && hintClient && request.clientId !== hintClient) return { redirectTo: null };
    const clientId = request.clientId ?? hintClient;
    const client = clientId ? await this.clients.findActive(clientId) : null;

    if (hint && client && typeof hint.sub === 'string' && typeof hint.sid === 'string') {
      await this.sessions.terminateOne(hint.sub, hint.sid, 'logout');
      await this.audit.record({ action: 'sso:logout', outcome: 'success', actorId: hint.sub, resourceType: 'sso-clients', resourceId: client.id, details: { clientId: client.clientId } });
    }
    const target = request.postLogoutRedirectUri;
    if (!client || !target || !client.postLogoutRedirectUris.includes(target)) return { redirectTo: null };
    return { redirectTo: withParams(target, { state: request.state }) };
  }

  /** The claims of a valid access token issued to an app (signature, user, session), or null. */
  async verifyAppToken(token: string): Promise<(JwtClaims & { sub: string }) | null> {
    let claims: JwtClaims;
    try {
      claims = await this.accessTokens.verify(token);
    } catch {
      return null;
    }
    if (typeof claims.sub !== 'string' || typeof claims[CLIENT_ID_CLAIM] !== 'string') return null;
    const loaded = await this.loader.load(claims.sub);
    if (!loaded || loaded.user.status !== 'active') return null;
    const issuedAtMs = typeof claims[ISSUED_AT_MS_CLAIM] === 'number' ? claims[ISSUED_AT_MS_CLAIM] : (claims.iat ?? 0) * 1000;
    if (loaded.sessionsValidAfter && issuedAtMs < loaded.sessionsValidAfter.getTime()) return null;
    const sid = claims[SESSION_ID_CLAIM];
    if (typeof sid === 'string' && (await this.sessions.isEnded(sid, claims.sub))) return null;
    return claims as JwtClaims & { sub: string };
  }
}
