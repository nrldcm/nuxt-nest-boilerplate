import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { isIP } from 'node:net';
import { parseCidrs } from '../access-control/condition.js';
import { AuditService } from '../audit/audit.service.js';
import type { AuthUser } from '../auth/auth-user.js';
import { ApiException } from '../common/http/api-exception.js';
import type { Env } from '../config/env.js';

const MAPPED_IPV4 = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i;

export function isAddressAllowed(allowlist: readonly string[], address: string | undefined): boolean {
  if (allowlist.length === 0) return true;
  if (!address) return false;
  const ip = MAPPED_IPV4.exec(address)?.[1] ?? address;
  const family = isIP(ip);
  const blocks = parseCidrs([...allowlist]);
  return family !== 0 && blocks !== null && blocks.check(ip, family === 4 ? 'ipv4' : 'ipv6');
}

/** Limits the console to SYSTEM_CONSOLE_IP_ALLOWLIST. The client address is the one Express resolves with TRUST_PROXY. */
@Injectable()
export class SystemConsoleGuard implements CanActivate {
  private readonly allowlist: string[];

  constructor(
    config: ConfigService<Env, true>,
    private readonly audit: AuditService,
  ) {
    this.allowlist = config.get('SYSTEM_CONSOLE_IP_ALLOWLIST', { infer: true });
  }

  get restricted(): boolean {
    return this.allowlist.length > 0;
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<{ ip?: string; user?: AuthUser | null }>();
    if (isAddressAllowed(this.allowlist, request.ip)) return true;
    await this.audit.record({ action: 'system:console-denied', outcome: 'denied', actorId: request.user?.id ?? null, resourceType: 'system' });
    throw new ApiException(403, 'console_ip_not_allowed', 'The system console cannot be used from this network address');
  }
}
