import { applyDecorators } from '@nestjs/common';
import { Can, Policy } from '@nestjs/authorization';
import { ApiBearerAuth, ApiExtension, ApiForbiddenResponse, ApiUnauthorizedResponse } from '@nestjs/swagger';
import type { AuthUser } from '../auth/auth-user.js';
import { errorResponseSchema } from '../common/http/error-response.js';
import { AccessControlService } from './access-control.service.js';
import type { Action } from './permissions.js';

@Policy()
export class AccessPolicy {
  constructor(private readonly access: AccessControlService) {}

  async perform(user: AuthUser | null, action: Action): Promise<boolean> {
    if (!user) return false;
    return (await this.access.decide(user, action)).allowed;
  }

  async performAny(user: AuthUser | null, actions: readonly Action[]): Promise<boolean> {
    if (!user) return false;
    for (const action of actions) if ((await this.access.decide(user, action)).allowed) return true;
    return false;
  }
}

/** Route-level RBAC/PBAC check. Record-level ABAC runs in the service with the record. */
export const RequirePermission = (action: Action) =>
  applyDecorators(
    Can(AccessPolicy, 'perform', () => [action] as const),
    ApiBearerAuth(),
    ApiExtension('x-required-permission', action),
    ApiUnauthorizedResponse({ description: 'Missing, invalid or expired access token', standardSchema: errorResponseSchema }),
    ApiForbiddenResponse({ description: `Requires permission \`${action}\``, standardSchema: errorResponseSchema }),
  );

/** Route-level check that passes when the caller may perform at least one of the actions. */
export const RequireAnyPermission = (...actions: [Action, ...Action[]]) =>
  applyDecorators(
    Can(AccessPolicy, 'performAny', () => [actions] as const),
    ApiBearerAuth(),
    ApiExtension('x-required-permission', actions.join(' | ')),
    ApiUnauthorizedResponse({ description: 'Missing, invalid or expired access token', standardSchema: errorResponseSchema }),
    ApiForbiddenResponse({
      description: `Requires one of the permissions ${actions.map((a) => `\`${a}\``).join(', ')}`,
      standardSchema: errorResponseSchema,
    }),
  );

/** Any signed-in user. */
export const Authenticated = () =>
  applyDecorators(
    Can.Anyone(),
    ApiBearerAuth(),
    ApiUnauthorizedResponse({ description: 'Missing, invalid or expired access token', standardSchema: errorResponseSchema }),
  );
