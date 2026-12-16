import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtVerifier } from '@nestjs/authentication';
import type { Request } from 'express';
import { AuthUserLoader } from '../auth/auth-user.loader.js';
import type { Env } from '../config/env.js';

/** The roles of the caller of a public route, when it sends a valid access token; null for anyone else. */
@Injectable()
export class CallerRoles {
  private readonly verifier: JwtVerifier;

  constructor(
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

  async of(request: Pick<Request, 'header'>): Promise<string[] | null> {
    const token = request.header('authorization')?.match(/^Bearer\s+(\S+)$/i)?.[1];
    if (!token) return null;
    try {
      const claims = await this.verifier.verify(token);
      if (typeof claims.sub !== 'string') return null;
      const loaded = await this.loader.load(claims.sub);
      return loaded && loaded.user.status === 'active' ? loaded.user.roles.map((role) => role.name) : null;
    } catch {
      return null;
    }
  }
}
