import { Injectable } from '@nestjs/common';
import { AuthenticationError, AuthenticationRegistry, JwtBearerProvider, type JwtClaims, type MfaState } from '@nestjs/authentication';
import { AuthUserLoader } from './auth-user.loader.js';
import type { AuthUser } from './auth-user.js';
import { CLIENT_ID_CLAIM, hasScope } from '../sso/sso-protocol.js';
import { SessionsService } from './sessions/sessions.service.js';
import { DEVICE_CLAIM, ISSUED_AT_MS_CLAIM, MFA_METHOD_CLAIM, SESSION_ID_CLAIM } from './token-claims.js';

const MFA_AMR = new Set(['mfa', 'otp', 'hwk']);

export { DEVICE_CLAIM, ISSUED_AT_MS_CLAIM, MFA_METHOD_CLAIM, SESSION_ID_CLAIM };

const hasMfa = (claims: JwtClaims): boolean =>
  (Array.isArray(claims.amr) && claims.amr.some((v) => MFA_AMR.has(String(v)))) || typeof claims[MFA_METHOD_CLAIM] === 'string';

export const SESSION_TERMINATED_CODE = 'session_terminated';

/**
 * Verifies bearer access tokens and loads the user on every request, so suspensions,
 * deletions, role and grant changes apply immediately. Tokens issued before the
 * user's sessions were revoked (password change, sign-out everywhere, suspension)
 * are refused even while unexpired, and so are the tokens of a session that was ended
 * on its own (sign-out, device revoked, ended from another device): 401 `session_terminated`.
 */
@Injectable()
export class JwtAuthProvider extends JwtBearerProvider<AuthUser> {
  constructor(
    private readonly loader: AuthUserLoader,
    private readonly sessions: SessionsService,
    registry: AuthenticationRegistry,
  ) {
    super();
    registry.registerProvider(this);
  }

  protected async validate(claims: JwtClaims): Promise<AuthUser | null> {
    if (typeof claims.sub !== 'string' || typeof claims.iat !== 'number') return null;
    // A token issued to a single sign-on app works on the API only when the app was granted the `api` scope.
    const clientId = typeof claims[CLIENT_ID_CLAIM] === 'string' ? claims[CLIENT_ID_CLAIM] : undefined;
    if (claims[CLIENT_ID_CLAIM] !== undefined && (!clientId || !hasScope(claims, 'api'))) return null;
    const mfa = hasMfa(claims);
    const loaded = await this.loader.load(claims.sub, mfa);
    if (!loaded || loaded.user.status !== 'active') return null;
    const issuedAtMs = typeof claims[ISSUED_AT_MS_CLAIM] === 'number' ? claims[ISSUED_AT_MS_CLAIM] : claims.iat * 1000;
    if (loaded.sessionsValidAfter && issuedAtMs < loaded.sessionsValidAfter.getTime()) return null;
    const sessionId = typeof claims[SESSION_ID_CLAIM] === 'string' ? claims[SESSION_ID_CLAIM] : undefined;
    const user = clientId ? { ...loaded.user, clientId } : loaded.user;
    if (!sessionId) return user;
    if (await this.sessions.isEnded(sessionId, loaded.user.id)) {
      throw new AuthenticationError('Session terminated', {
        code: SESSION_TERMINATED_CODE,
        challenge: 'Bearer realm="api", error="invalid_token", error_description="session terminated"',
      });
    }
    void this.sessions.touch(sessionId);
    return { ...user, sessionId };
  }

  protected override mfaState(claims: JwtClaims): MfaState | undefined {
    return hasMfa(claims) ? 'verified' : undefined;
  }
}
