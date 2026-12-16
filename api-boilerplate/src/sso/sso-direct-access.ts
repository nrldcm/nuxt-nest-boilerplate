import { JwtVerifier } from '@nestjs/authentication';
import type { Request } from 'express';
import type { Env } from '../config/env.js';
import { CLIENT_ID_CLAIM, hasScope } from './sso-protocol.js';

export type DirectAccessCheck = (req: Request) => Promise<boolean>;

/** The one route a token with only the `notifications` scope may reach. */
export const APP_NOTIFICATIONS_PATH = /^\/api\/v1\/sso\/notifications\/?$/;
const BEARER = /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/;

/**
 * With `SSO_DIRECT_API_ACCESS=true`, a request that carries a valid access token issued to a single sign-on app with
 * the `api` scope may skip the BFF's request signature and response encryption. This check only decides that; the
 * guards still authenticate the token (session, user status, revocation) and authorize the route as usual.
 * Returns undefined when the switch is off, so the middlewares behave exactly as before.
 */
export function ssoDirectAccess(config: Pick<Env, 'SSO_DIRECT_API_ACCESS' | 'JWT_ACCESS_SECRET' | 'JWT_ISSUER' | 'JWT_AUDIENCE'>): DirectAccessCheck | undefined {
  if (!config.SSO_DIRECT_API_ACCESS) return undefined;
  const verifier = new JwtVerifier({
    key: config.JWT_ACCESS_SECRET,
    algorithms: ['HS256'],
    issuer: config.JWT_ISSUER,
    audience: config.JWT_AUDIENCE,
    type: 'at+jwt',
  });
  return async (req) => {
    const token = BEARER.exec(req.header('authorization') ?? '')?.[1];
    if (!token) return false;
    try {
      const claims = await verifier.verify(token);
      if (typeof claims[CLIENT_ID_CLAIM] !== 'string') return false;
      // The `notifications` scope alone opens the notification route only, not the rest of the API.
      return hasScope(claims, 'api') || (hasScope(claims, 'notifications') && APP_NOTIFICATIONS_PATH.test(req.path));
    } catch {
      return false;
    }
  };
}
