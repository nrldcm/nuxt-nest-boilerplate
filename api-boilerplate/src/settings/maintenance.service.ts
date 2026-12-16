import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtVerifier } from '@nestjs/authentication';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { AuthUserLoader } from '../auth/auth-user.loader.js';
import { ApiException } from '../common/http/api-exception.js';
import { currentRequest } from '../common/request-context.js';
import type { Env } from '../config/env.js';
import { SettingsService, type MaintenanceState } from './settings.service.js';

const DEFAULT_RETRY_AFTER_SECONDS = 60;
const MAX_RETRY_AFTER_SECONDS = 24 * 3600;

const EXEMPT = [/^\/api\/health(\/|$)/, /^\/api\/metrics(\/|$)/];
const STATUS_PATH = /^\/api\/v1\/status\/?$/;
/** Sign-in endpoints stay reachable so that users in allowRoles can authenticate; the pipeline checks the role itself. */
const IDENTIFICATION = [
  /^\/api\/v1\/auth\/(login|refresh|logout)\/?$/,
  /^\/api\/v1\/auth\/mfa\/(challenge|verify)\/?$/,
  /^\/api\/v1\/auth\/oauth\/[^/]+\/(start|callback)\/?$/,
  /^\/api\/v1\/auth\/oauth\/providers\/?$/,
];

export class MaintenanceException extends ApiException {
  constructor(state: Pick<MaintenanceState, 'message' | 'endsAt'>, now = Date.now()) {
    const seconds = state.endsAt ? Math.ceil((new Date(state.endsAt).getTime() - now) / 1000) : DEFAULT_RETRY_AFTER_SECONDS;
    super(503, 'maintenance', state.message ?? 'The system is under maintenance.', {
      extra: { endsAt: state.endsAt },
      headers: { 'Retry-After': String(Math.min(Math.max(seconds, 1), MAX_RETRY_AFTER_SECONDS)) },
    });
  }
}

@Injectable()
export class MaintenanceService {
  private readonly verifier: JwtVerifier;

  constructor(
    private readonly settings: SettingsService,
    private readonly loader: AuthUserLoader,
    config: ConfigService<Env, true>,
  ) {
    this.verifier = new JwtVerifier({
      key: config.get('JWT_ACCESS_SECRET', { infer: true }),
      algorithms: ['HS256'],
      issuer: config.get('JWT_ISSUER', { infer: true }),
      audience: config.get('JWT_AUDIENCE', { infer: true }),
      type: 'at+jwt',
    });
  }

  /** Refuses users outside allowRoles while maintenance is active. */
  async assertUserAllowed(roleNames: readonly string[]): Promise<void> {
    const state = await this.settings.maintenance();
    if (state.active && !roleNames.some((role) => state.allowRoles.includes(role))) throw new MaintenanceException(state);
  }

  isExempt(method: string, path: string): boolean {
    if (method === 'OPTIONS') return true;
    if (EXEMPT.some((pattern) => pattern.test(path))) return true;
    if (method === 'GET' && STATUS_PATH.test(path)) return true;
    return method === 'POST' || method === 'GET' ? IDENTIFICATION.some((pattern) => pattern.test(path)) : false;
  }

  middleware(): RequestHandler {
    return (req: Request, res: Response, next: NextFunction) => {
      if (!req.path.startsWith('/api/') || this.isExempt(req.method, req.path)) return next();
      void this.check(req).then(
        (refusal) => {
          if (!refusal) return next();
          const requestId = currentRequest()?.requestId;
          res.setHeader('Retry-After', refusal.retryAfter);
          res.status(503).json({
            statusCode: 503,
            error: 'Service Unavailable',
            message: refusal.state.message,
            errorCode: 'maintenance',
            endsAt: refusal.state.endsAt,
            ...(requestId ? { requestId } : {}),
            timestamp: new Date().toISOString(),
          });
        },
        (error: unknown) => next(error),
      );
    };
  }

  private async check(req: Request): Promise<{ state: MaintenanceState; retryAfter: string } | null> {
    const state = await this.settings.maintenance();
    if (!state.active) return null;
    if (await this.isAllowedCaller(req, state.allowRoles)) return null;
    const exception = new MaintenanceException(state);
    return { state, retryAfter: (exception.getResponse() as { headers: Record<string, string> }).headers['Retry-After']! };
  }

  private async isAllowedCaller(req: Request, allowRoles: string[]): Promise<boolean> {
    const header = req.header('authorization');
    const token = header?.match(/^Bearer\s+(\S+)$/i)?.[1];
    if (!token) return false;
    try {
      const claims = await this.verifier.verify(token);
      if (typeof claims.sub !== 'string') return false;
      const loaded = await this.loader.load(claims.sub);
      return !!loaded && loaded.user.status === 'active' && loaded.user.roles.some((role) => allowRoles.includes(role.name));
    } catch {
      return false;
    }
  }
}
